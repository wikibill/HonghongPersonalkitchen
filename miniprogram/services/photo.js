// 照片显示地址与持久化临时链缓存：
// - 非 cloud:// 地址（https:// 或本地临时图）同步零延迟直出
// - cloud:// 临时链按 90 分钟持久化到异步本地缓存，冷启动与翻页无需反复调用云函数换链
const cloud = require("./cloud");
const api = require("./api");
const book = require("./book");
const storage = require("../utils/storage");

const CACHE_KEY = "photo_url_cache";
const TTL = 90 * 60 * 1000; // 云存储临时链默认 2 小时有效，缓存 90 分钟
const BATCH = 50;
const MAX_CACHE_ENTRIES = 400;
const BOOK_PHOTO = /^cloud:\/\/[^/]+\/(?:books\/([\w-]+)\/)?(?:covers|thumbs|steps|logs|wishes)\/[^/]+$/;

let cache = null; // 延迟从本地存储恢复：{ [fileID]: { url, expires } }
let queue = [];
let timer = null;
let saveTimer = null;
let functionMissing = false;

function ensureCache() {
  if (cache) return cache;
  const stored = storage.get(CACHE_KEY);
  const now = Date.now();
  cache = {};
  if (stored && typeof stored === "object") {
    Object.keys(stored).forEach((id) => {
      const entry = stored[id];
      if (entry && entry.url && entry.expires > now) cache[id] = entry;
    });
  }
  return cache;
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const map = ensureCache();
    const now = Date.now();
    const entries = Object.entries(map)
      .filter(([, v]) => v && v.url && v.expires > now)
      .slice(-MAX_CACHE_ENTRIES);
    const compact = Object.fromEntries(entries);
    cache = compact;
    storage.setAsync(CACHE_KEY, compact);
  }, 400);
}

function isCloudFile(id) {
  return typeof id === "string" && id.indexOf("cloud://") === 0;
}

// 同步零延迟读取：非 cloud:// 原样返回，cloud:// 命中缓存直接返回，否则返回 null 走异步批量换链
function peekUrl(id) {
  if (!id) return "";
  if (!isCloudFile(id)) return id;
  const hit = ensureCache()[id];
  if (hit && hit.expires > Date.now()) return hit.url;
  return null;
}

async function flush() {
  timer = null;
  const batch = queue;
  queue = [];
  const ids = [...new Set(batch.map((b) => b.id))];
  const urls = {};
  try {
    if (functionMissing) throw new Error("FUNCTION_NOT_FOUND");
    const parts = [];
    for (let i = 0; i < ids.length; i += BATCH) parts.push(api.call("urls", { fileIDs: ids.slice(i, i + BATCH) }));
    (await Promise.all(parts)).forEach((res) => Object.assign(urls, res.urls || {}));
    const expires = Date.now() + TTL;
    const map = ensureCache();
    Object.keys(urls).forEach((id) => {
      if (urls[id]) map[id] = { url: urls[id], expires };
    });
    scheduleSave();
  } catch (err) {
    if (err.code === "NO_API" || cloud.isFunctionMissing(err)) functionMissing = true;
    ids.forEach((id) => {
      urls[id] = id;
    });
  }
  batch.forEach((b) => b.resolve(urls[b.id] || ""));
}

function urlOf(id, fresh) {
  if (!isCloudFile(id)) return Promise.resolve(id || "");
  if (!fresh) {
    const hit = peekUrl(id);
    if (hit) return Promise.resolve(hit);
  }
  return new Promise((resolve) => {
    queue.push({ id, resolve });
    if (!timer) timer = setTimeout(flush, 16);
  });
}

function remove(ids, bookId = book.currentId()) {
  const list = [...new Set(ids.filter((id) => {
    const match = isCloudFile(id) && BOOK_PHOTO.exec(id);
    return match && (match[1] || "legacy") === bookId;
  }))];
  if (!list.length) return Promise.resolve();
  const map = ensureCache();
  list.forEach((id) => delete map[id]);
  scheduleSave();
  return api.call("removeFiles", { bookId, fileIDs: list }).catch(async (err) => {
    if (err.code !== "NO_API") return;
    cloud.init();
    const batches = [];
    for (let i = 0; i < list.length; i += BATCH) batches.push(list.slice(i, i + BATCH));
    await Promise.allSettled(batches.map(async (fileList) => wx.cloud.deleteFile({ fileList })));
  });
}

async function read(id) {
  try {
    return (await api.call("readFile", { fileID: id })).base64 || "";
  } catch (err) {
    return "";
  }
}

async function check(fileIDs) {
  const list = [...new Set(fileIDs.filter(isCloudFile))].slice(0, BATCH);
  if (!list.length) return { name: "照片", ok: true, text: "还没有照片" };
  try {
    const res = await api.call("urls", { fileIDs: list });
    const missing = (res.missing || []).length + (res.denied || []).length;
    if (!missing) return { name: "照片", ok: true, text: `正常（试了 ${list.length} 张）` };
    return { name: "照片", ok: false, text: `试了 ${list.length} 张，${missing} 张已经不在云存储里了` };
  } catch (err) {
    return { name: "照片", ok: false, text: cloud.explain(err).message };
  }
}

module.exports = { isCloudFile, peekUrl, urlOf, remove, read, check };
