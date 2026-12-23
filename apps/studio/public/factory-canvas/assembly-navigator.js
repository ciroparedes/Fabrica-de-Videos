import { findSceneAt, timecode } from './scene-navigation.js';

export class AssemblyNavigator {
  constructor(root, { onChange }) {
    this.onChange = onChange;
    this.select = root.querySelector('#fc-scene-select');
    this.previous = root.querySelector('#fc-scene-previous');
    this.next = root.querySelector('#fc-scene-next');
    this.follow = root.querySelector('#fc-scene-follow');
    this.counter = root.querySelector('#fc-scene-time');
    this.reset();

    this.previous.addEventListener('click', () => this._move(-1));
    this.next.addEventListener('click', () => this._move(1));
    this.select.addEventListener('change', () => this.selectScene(this.select.value));
    this.follow.addEventListener('click', () => {
      this.autofollow = !this.autofollow;
      this.track = null;
      if (this.autofollow && this._latestSceneId) this.selectScene(this._latestSceneId, { manual: false });
      this._refresh();
    });
  }

  reset() {
    this.sourceMeta = null;
    this._sceneKey = null;
    this.scenes = [];
    this.duration = 0;
    this._mediaDuration = 0;
    this.video = null;
    this._pendingVideoTime = null;
    this.seconds = 0;
    this.track = null;
    this.autofollow = true;
    this.final = false;
    this._latestSceneId = null;
    this._lastAutoMove = -Infinity;
  }

  sync(meta, final) {
    if (this.sourceMeta === meta && this.final === final) return;
    this.sourceMeta = meta;
    this.final = final;
    this.scenes = meta.scenes || [];
    this.duration = Math.max(0, Number(meta.durationSec) || this._mediaDuration);
    this.seconds = Math.min(this.seconds, this.duration);
    const key = JSON.stringify([this.duration, this.scenes]);
    if (this._sceneKey !== key) {
      this._sceneKey = key;
      this._renderScenes();
    }
    this._refresh();
  }

  get scene() {
    return findSceneAt(this.scenes, this.seconds);
  }

  attachVideo(video) {
    this.video = video;
    this._pendingVideoTime = this.seconds;
    const readTime = () => {
      this.seconds = Math.min(video.currentTime, this.duration || video.currentTime);
      this._refresh();
    };
    const applyTime = () => {
      if (Number.isFinite(video.duration) && video.duration > 0 && this.duration === 0) {
        this._mediaDuration = video.duration;
        this.duration = video.duration;
        this._renderScenes();
        this._refresh();
      }
      this._seekVideo();
    };
    video.addEventListener('timeupdate', () => {
      if (this._pendingVideoTime === null) readTime();
    });
    video.addEventListener('seeked', () => {
      this._pendingVideoTime = null;
      readTime();
    });
    if (video.readyState >= 1) applyTime();
    else video.addEventListener('loadedmetadata', applyTime, { once: true });
  }

  _seekVideo() {
    const video = this.video;
    if (video?.readyState < 1 || this._pendingVideoTime === null || !Number.isFinite(video?.duration)) return;
    const target = Math.min(this._pendingVideoTime, video.duration);
    if (!video.seeking && Math.abs(video.currentTime - target) < .025) this._pendingVideoTime = null;
    else video.currentTime = target;
  }

  selectScene(id, { manual = true } = {}) {
    const scene = this.scenes.find(item => item.id === id);
    if (scene) this.seek(scene.startSec, { manual });
  }

  trackScene(track, seconds) {
    this.track = track;
    this.seek(Number.isFinite(seconds) ? seconds : this.seconds, { keepTrack: true });
  }

  seek(seconds, { manual = true, keepTrack = false } = {}) {
    if (manual) this.autofollow = false;
    if (!keepTrack) this.track = null;
    this.seconds = Math.max(0, Math.min(this.duration, Number(seconds) || 0));
    this._refresh();
    if (manual && this.video?.isConnected) {
      this._pendingVideoTime = this.seconds;
      this._seekVideo();
    } else if (manual) {
      this.onChange({ seconds: this.seconds, seek: true });
    }
  }

  receiveMaterial(material) {
    if (!material.sceneId || this.final) return;
    this._latestSceneId = material.sceneId;
    const now = performance.now();
    if (material.followed || (this.autofollow && now - this._lastAutoMove >= 900)) {
      this._lastAutoMove = now;
      this.selectScene(material.sceneId, { manual: false });
    }
  }

  _move(step) {
    const current = this.scenes.indexOf(this.scene);
    const next = current >= 0 ? current + step : step > 0 ? 0 : this.scenes.length - 1;
    if (this.scenes[next]) this.selectScene(this.scenes[next].id);
  }

  _renderScenes() {
    this.select.replaceChildren(new Option('Escena', ''), ...this.scenes.map((scene, i) =>
      new Option(`${String(i + 1).padStart(2, '0')} · ${scene.title}`, scene.id)));
  }

  _refresh() {
    const scene = this.scene;
    const i = this.scenes.indexOf(scene);
    this.select.value = scene?.id || '';
    this.select.disabled = !this.scenes.length;
    this.previous.disabled = i === 0 || !this.scenes.length;
    this.next.disabled = i === this.scenes.length - 1 || !this.scenes.length;
    this.follow.hidden = this.final || !this.scenes.length;
    this.follow.setAttribute('aria-pressed', String(this.autofollow));
    const time = `${timecode(this.seconds)} / ${timecode(this.duration)}`;
    this.counter.hidden = !(this.duration > 0);
    if (this.counter.textContent !== time) this.counter.textContent = time;
    this.onChange({ scene, number: i + 1, total: this.scenes.length, seconds: this.seconds, track: this.track });
  }
}
