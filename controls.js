import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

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
	_init(getPlayer, onActivatePlayer){
		super._init({reactive: false, can_focus: false, style_class: 'mpris-label-now-playing-item'});
		this._getPlayer = getPlayer;
		this._artUrl = null;

		const card = new St.BoxLayout({
			orientation: Clutter.Orientation.VERTICAL,
			style_class: 'mpris-label-card',
			x_expand: true,
		});
		this.add_child(card);

		// header: clicking it focuses the player app
		const headerBox = new St.BoxLayout({style_class: 'mpris-label-card-header'});
		this._header = new St.Button({
			style_class: 'mpris-label-card-header-button',
			can_focus: true,
			x_expand: true,
			child: headerBox,
			accessible_name: 'Open player',
		});
		this._header.connect('clicked', onActivatePlayer);
		card.add_child(this._header);

		this._art = new St.Bin({style_class: 'mpris-label-card-art', y_align: Clutter.ActorAlign.CENTER});
		this._artFallback = new St.Icon({icon_name: 'audio-x-generic-symbolic', style_class: 'mpris-label-card-art-fallback'});
		this._art.set_child(this._artFallback);
		headerBox.add_child(this._art);

		const textBox = new St.BoxLayout({
			orientation: Clutter.Orientation.VERTICAL,
			style_class: 'mpris-label-card-text',
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		});
		headerBox.add_child(textBox);

		this._title = this._makeLabel('mpris-label-card-title');
		this._artist = this._makeLabel('mpris-label-card-artist');
		this._album = this._makeLabel('mpris-label-card-album');
		this._source = this._makeLabel('mpris-label-card-source');
		[this._title, this._artist, this._album, this._source].forEach(l => textBox.add_child(l));

		this._controls = new TransportControls(getPlayer, 'mpris-label-card-button', 'mpris-label-card-button mpris-label-card-play', {
			style_class: 'mpris-label-card-controls',
			x_align: Clutter.ActorAlign.CENTER,
			x_expand: true,
		});
		card.add_child(this._controls);

		this.update(getPlayer());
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
			this._setText(this._artist, '');
			this._setText(this._album, '');
			this._setText(this._source, '');
			this._setArt(null);
			return;
		}

		this._setText(this._title, player.title || player.identity || 'Unknown track');
		this._setText(this._artist, player.artist);
		this._setText(this._album, player.album);
		this._setText(this._source, player.identity);
		this._setArt(player.artUrl);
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
		// fallback icon may be detached from the tree; make sure it is freed
		if (!this._artFallback.get_parent())
			this._artFallback.destroy();
		super.destroy();
	}
});
