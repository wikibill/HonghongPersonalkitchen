// 显示云存储与网络照片：命中同步缓存时零延迟渲染，并启用微信原生 lazy-load 减少翻页首屏并发压力
const photo = require("../../services/photo");

Component({
  properties: {
    src: { type: String, value: "" },
    mode: { type: String, value: "scaleToFill" },
  },

  data: {
    url: "",
    loaded: false,
  },

  observers: {
    src(src) {
      this.show(src);
    },
  },

  lifetimes: {
    attached() {
      this.show(this.data.src);
    },
  },

  methods: {
    show(src) {
      if (src === this.shown) return Promise.resolve();
      this.shown = src;
      this.retried = false;
      const syncUrl = photo.peekUrl(src);
      if (syncUrl !== null) {
        if (syncUrl !== this.data.url) this.setData({ url: syncUrl, loaded: false });
        return Promise.resolve();
      }
      return this.load(src, false);
    },

    async load(src, fresh) {
      const url = await photo.urlOf(src, fresh);
      if (src !== this.shown) return;
      if (fresh && url === this.data.url) {
        this.triggerEvent("error", { src });
        return;
      }
      this.setData(url === this.data.url ? { url } : { url, loaded: false });
      if (!url && src) this.triggerEvent("error", { src });
    },

    onImageLoad() {
      if (!this.data.loaded) this.setData({ loaded: true });
    },

    onError() {
      const src = this.shown;
      if (!this.retried && photo.isCloudFile(src)) {
        this.retried = true;
        return this.load(src, true);
      }
      this.triggerEvent("error", { src });
      return Promise.resolve();
    },
  },
});
