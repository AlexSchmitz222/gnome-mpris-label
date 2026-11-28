import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

const ICON_PREV = 'media-skip-backward-symbolic';
const ICON_NEXT = 'media-skip-forward-symbolic';
const ICON_PLAY = 'media-playback-start-symbolic';
const ICON_PAUSE = 'media-playback-pause-symbolic';

function makeButton(iconName, styleClass, accessibleName, callback){
	const icon = new St.Icon({icon_name: iconName});
	const button = new St.Button({
		style_class: styleClass,
		can_focus: true,
		child: icon,
		accessible_name: accessibleName,
		y_align: Clutter.ActorAlign.CENTER,
	});
	button.connect('clicked', callback);
	return [button, icon];
}

function setEnabled(button, enabled){
	button.reactive = enabled;
	button.can_focus = enabled;
	button.opacity = enabled ? 255 : 100;
}

// microseconds -> "m:ss" or "h:mm:ss"
function formatTime(us){
	let total = Math.max(0, Math.floor(us / 1000000));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const sec = String(total % 60).padStart(2, '0');
	return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

// Escape a URL so it can be embedded in a CSS url('...') value
function cssUrl(url){
	return url.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
}

// prev / play-pause / next row used by the Now Playing card
const TransportControls = GObject.registerClass(
class TransportControls extends St.BoxLayout {
	_init(getPlayer, buttonClass, playButtonClass, params = {}){
		super._init(params);
		this._getPlayer = getPlayer;

		[this._prev] = makeButton(ICON_PREV, buttonClass, 'Previous track',
			() => this._getPlayer()?.goPrevious());
		[this._playPause, this._playPauseIcon] = makeButton(ICON_PLAY, playButtonClass, 'Play or pause',
			() => this._getPlayer()?.toggleStatus());
		[this._next] = makeButton(ICON_NEXT, buttonClass, 'Next track',
			() => this._getPlayer()?.goNext());

		this.add_child(this._prev);
		this.add_child(this._playPause);
		this.add_child(this._next);
	}

	update(player){
		const playing = player?.playbackStatus == 'Playing';
		this._playPauseIcon.icon_name = playing ? ICON_PAUSE : ICON_PLAY;
		this._playPause.accessible_name = playing ? 'Pause' : 'Play';

		setEnabled(this._prev, !!player?.canGoPrevious);
		setEnabled(this._next, !!player?.canGoNext);
		setEnabled(this._playPause, !!player);
	}
});

// Menu card: album art, track info, large transport buttons
export const NowPlayingItem = GObject.registerClass(
class NowPlayingItem extends PopupMenu.PopupBaseMenuItem {
	_init(getPlayer, onActivatePlayer, onOpenSettings, settings){
		super._init({reactive: false, can_focus: false, style_class: 'mpris-label-now-playing-item'});
		this._getPlayer = getPlayer;
		this._settings = settings;
		this._artUrl = null;

		// one wide row: art | text + progress | controls | settings
		const card = new St.BoxLayout({style_class: 'mpris-label-card', x_expand: true});
		const width = settings?.get_int('card-width');
		if (width > 0)
			card.set_style(`width: ${width}px;`);
		this.add_child(card);

		// album art and track text both focus the player app when clicked
		this._art = new St.Bin({style_class: 'mpris-label-card-art'});
		this._artFallback = new St.Icon({icon_name: 'audio-x-generic-symbolic', style_class: 'mpris-label-card-art-fallback'});
		this._art.set_child(this._artFallback);
		const artButton = new St.Button({
			style_class: 'mpris-label-card-art-button',
			child: this._art,
			y_align: Clutter.ActorAlign.CENTER,
			accessible_name: 'Open player',
		});
		artButton.connect('clicked', onActivatePlayer);
		artButton.visible = settings?.get_boolean('card-show-art') ?? true;
		card.add_child(artButton);

		const middle = new St.BoxLayout({
			orientation: Clutter.Orientation.VERTICAL,
			style_class: 'mpris-label-card-middle',
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		});
		card.add_child(middle);

		const textBox = new St.BoxLayout({
			orientation: Clutter.Orientation.VERTICAL,
			style_class: 'mpris-label-card-text',
			x_expand: true,
		});
		this._header = new St.Button({
			style_class: 'mpris-label-card-header-button',
			can_focus: true,
			x_expand: true,
			child: textBox,
			accessible_name: 'Open player',
		});
		this._header.connect('clicked', onActivatePlayer);
		middle.add_child(this._header);

		this._title = this._makeLabel('mpris-label-card-title');
		this._subtitle = this._makeLabel('mpris-label-card-artist');
		textBox.add_child(this._title);
		textBox.add_child(this._subtitle);

		// progress: elapsed | slider | remaining
		this._progressBox = new St.BoxLayout({style_class: 'mpris-label-card-progress', x_expand: true});
		this._elapsed = new St.Label({style_class: 'mpris-label-card-time', y_align: Clutter.ActorAlign.CENTER});
		this._remaining = new St.Label({style_class: 'mpris-label-card-time mpris-label-card-time-remaining', y_align: Clutter.ActorAlign.CENTER});
		this._slider = new Slider(0);
		this._slider.x_expand = true;
		this._slider.y_align = Clutter.ActorAlign.CENTER;
		this._slider.accessible_name = 'Playback position';
		this._progressBox.add_child(this._elapsed);
		this._progressBox.add_child(this._slider);
		this._progressBox.add_child(this._remaining);
		middle.add_child(this._progressBox);

		this._position = null;   // last known position (us)
		this._positionTime = 0;  // monotonic time when it was measured (us)
		this._dragging = false;
		this._settingSlider = false;
		this._tickId = 0;
		this._pollCounter = 0;

		this._slider.connect('drag-begin', () => { this._dragging = true; });
		this._slider.connect('drag-end', () => {
			this._dragging = false;
			this._seekToSlider();
		});
		this._slider.connect('notify::value', () => {
			if (this._dragging)
				this._showTimes(this._slider.value * this._length());
			else if (!this._settingSlider) //keyboard / scroll
				this._seekToSlider();
		});

		this._controls = new TransportControls(getPlayer, 'mpris-label-card-button', 'mpris-label-card-button mpris-label-card-play', {
			style_class: 'mpris-label-card-controls',
			y_align: Clutter.ActorAlign.CENTER,
		});
		card.add_child(this._controls);

		const [settingsButton] = makeButton('emblem-system-symbolic', 'mpris-label-card-settings', 'Settings', onOpenSettings);
		settingsButton.y_align = Clutter.ActorAlign.START;
		card.add_child(settingsButton);

		this.update(getPlayer());
	}

	// start/stop live position updates (only while the menu is open)
	setActive(active){
		if (active && !this._tickId){
			this._pollCounter = 0;
			this._pollPosition();
			this._tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
				// re-query the player every second, extrapolate in between
				if (++this._pollCounter % 4 == 0)
					this._pollPosition();
				this._renderProgress();
				return GLib.SOURCE_CONTINUE;
			});
		}
		else if (!active && this._tickId){
			GLib.Source.remove(this._tickId);
			this._tickId = 0;
		}
	}

	_length(){
		return this._getPlayer()?.length || 0;
	}

	_pollPosition(){
		const player = this._getPlayer();
		if (!player)
			return;
		player.getPosition(position => {
			if (!this._tickId || player != this._getPlayer()) //closed or player switched meanwhile
				return;
			if (position != null){
				this._position = position;
				this._positionTime = GLib.get_monotonic_time();
			}
			this._renderProgress();
		});
	}

	_currentPosition(){
		if (this._position == null)
			return null;
		let position = this._position;
		if (this._getPlayer()?.playbackStatus == 'Playing')
			position += GLib.get_monotonic_time() - this._positionTime;
		const length = this._length();
		return length > 0 ? Math.min(position, length) : position;
	}

	_renderProgress(){
		const player = this._getPlayer();
		const length = this._length();
		const position = this._currentPosition();

		// hide for streams / players that do not report length or position
		const enabled = this._settings?.get_boolean('card-show-progress') ?? true;
		this._progressBox.visible = enabled && !!player && length > 0 && position != null;
		if (!this._progressBox.visible)
			return;

		this._slider.reactive = player.canSeek;
		this._slider.can_focus = player.canSeek;

		if (this._dragging)
			return;

		this._settingSlider = true;
		this._slider.value = Math.min(Math.max(position / length, 0), 1);
		this._settingSlider = false;
		this._showTimes(position);
	}

	_showTimes(position){
		const length = this._length();
		this._elapsed.text = formatTime(position);
		this._remaining.text = '-' + formatTime(length - position);
	}

	_seekToSlider(){
		const player = this._getPlayer();
		const length = this._length();
		if (!player || !player.canSeek || length <= 0)
			return;
		const target = this._slider.value * length;
		player.setPosition(target, this._currentPosition());
		this._position = target;
		this._positionTime = GLib.get_monotonic_time();
		this._renderProgress();
	}

	_makeLabel(styleClass){
		const label = new St.Label({style_class: styleClass, x_expand: true});
		label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
		return label;
	}

	_setText(label, text){
		label.text = text || '';
		label.visible = !!text;
	}

	update(player){
		this._controls.update(player);

		if (!player){
			this._setText(this._title, 'Nothing playing');
			this._setText(this._subtitle, '');
			this._setArt(null);
			this._renderProgress();
			return;
		}

		this._setText(this._title, player.title || player.identity || 'Unknown track');
		const hideAlbum = this._settings?.get_boolean('hide-album-if-artist') && player.albumMatchesArtist();
		this._setText(this._subtitle, [player.artist, hideAlbum ? '' : player.album].filter(t => t).join(' — '));
		const artUrl = player.artUrl;
		const trackChanged = this._trackKey !== undefined && this._trackKey != player.address + player.trackId + player.title;
		this._trackKey = player.address + player.trackId + player.title;
		this._setArt(artUrl);

		if (trackChanged && this._tickId){
			this._position = null;
			this._pollPosition();
		}
		this._renderProgress();
	}

	_setArt(url){
		if (url == this._artUrl)
			return;
		this._artUrl = url;

		if (url){
			this._art.set_child(null);
			this._art.set_style(`background-image: url('${cssUrl(url)}');`);
		}
		else {
			this._art.set_style(null);
			this._art.set_child(this._artFallback);
		}
	}

	destroy(){
		this.setActive(false);
		// fallback icon may be detached from the tree; make sure it is freed
		if (!this._artFallback.get_parent())
			this._artFallback.destroy();
		super.destroy();
	}
});
