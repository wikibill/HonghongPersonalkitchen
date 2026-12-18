// 菜篮与多份独立点笺管理（plans 集合 current 文档）：
//   items    当前菜单页的待下单草稿车（确认下单后自动清空，方便继续点第二份）
//   orders   已确认下单的点笺列表（每份独立锁定，各自可取消点单、改时间备注、做菜、开饭）
//   order    指向最新一份点笺（向后兼容）
//   checked / extras / shoppingOverrides  汇总全部有效点笺的买菜清单状态
const { createSharedDoc } = require("./shared-doc");
const api = require("./api");
const book = require("./book");
const store = require("./store");
const pantry = require("./pantry");
const { newId } = require("../utils/id");
const { normalizeOrder } = require("../utils/order");
const { buildShoppingList } = require("../utils/shopping");

const clone = (data) => JSON.parse(JSON.stringify(data));

function normalize(doc) {
  const p = { items: {}, checked: {}, extras: {}, shoppingOverrides: {}, orders: [], order: null };
  const items = (doc && doc.items) || {};
  Object.keys(items).forEach((id) => {
    const n = parseInt(items[id], 10);
    if (n > 0) p.items[id] = n;
  });
  const checked = (doc && doc.checked) || {};
  Object.keys(checked).forEach((key) => {
    if (checked[key]) p.checked[key] = checked[key];
  });
  const overrides = (doc && doc.shoppingOverrides) || {};
  Object.keys(overrides).forEach((key) => {
    if (overrides[key]) p.shoppingOverrides[key] = true;
  });
  const extras = (doc && doc.extras) || {};
  Object.keys(extras).forEach((key) => {
    const e = extras[key];
    if (e && e.name) p.extras[key] = { name: String(e.name), createdAt: Number(e.createdAt) || 0 };
  });
  if (doc && Array.isArray(doc.orders)) {
    p.orders = doc.orders.map(normalizeOrder).filter(Boolean);
  } else {
    const single = normalizeOrder(doc && doc.order);
    if (single) {
      p.orders = [single];
      // 兼容旧版单单缓存：旧 doc.items 属于那份旧单，不残留到新草稿车
      p.items = {};
    }
  }
  p.order = p.orders.length ? p.orders[p.orders.length - 1] : null;
  return p;
}

const doc = createSharedDoc({
  id: "current",
  cacheKey: "plan_cache",
  label: "菜篮",
  normalize,
  onChange: (value) => updateBadge(value),
});

// ---------- 菜单页当前草稿车 ----------

function getBasket() {
  return clone(doc.current().items);
}

function getCount(basket) {
  return Object.keys(basket || {}).reduce((sum, id) => sum + (basket[id] || 0), 0);
}

function add(id) {
  doc.write(
    (p) => {
      p.items[id] = (p.items[id] || 0) + 1;
    },
    (_) => ({ [`items.${id}`]: _.inc(1) })
  );
  return getBasket();
}

function remove(id) {
  const left = (doc.current().items[id] || 0) - 1;
  doc.change(
    (p) => {
      if (left > 0) p.items[id] = left;
      else delete p.items[id];
    },
    (bookId) => api.call("editBasket", { bookId, operation: "removeOne", ids: [id] })
  );
  return getBasket();
}

function addMany(counts) {
  const ids = Object.keys(counts).filter((id) => counts[id] > 0);
  if (!ids.length) return getBasket();
  doc.write(
    (p) => {
      ids.forEach((id) => {
        p.items[id] = (p.items[id] || 0) + counts[id];
      });
    },
    (_) => {
      const data = {};
      ids.forEach((id) => {
        data[`items.${id}`] = _.inc(counts[id]);
      });
      return data;
    }
  );
  return getBasket();
}

function drop(id) {
  return dropMany([id]);
}

function dropMany(ids) {
  if (!ids.length) return getBasket();
  doc.change(
    (p) => {
      ids.forEach((id) => delete p.items[id]);
    },
    (bookId) => api.call("editBasket", { bookId, operation: "drop", ids })
  );
  return getBasket();
}

async function clear(plan = getPlan(), bookId = book.currentId(), orderId = "") {
  await changePlan("editBasket", { operation: "clear", expectedItems: plan.items, orderId }, bookId);
  return getBasket();
}

// ---------- 多份独立点笺 ----------

function getOrders() {
  return clone(doc.current().orders || []);
}

function getOrder(orderId) {
  const list = doc.current().orders || [];
  if (orderId) {
    const found = list.find((o) => o.id === orderId);
    return found ? clone(found) : null;
  }
  return list.length ? clone(list[list.length - 1]) : null;
}

// 合并所有有效点笺的菜品份数（用于买菜清单与角标统计）
function getAllOrderItems(plan = doc.current()) {
  const merged = {};
  const list = (plan && plan.orders) || (plan && plan.order ? [plan.order] : []);
  list.forEach((order) => {
    const map = (order && order.items) || {};
    Object.keys(map).forEach((id) => {
      const q = Number(map[id]) || 0;
      if (q > 0) merged[id] = (merged[id] || 0) + q;
    });
  });
  return merged;
}

async function changePlan(action, params, bookId) {
  await book.ready();
  const target = bookId || book.currentId();
  await doc.flushWrites();
  const result = await api.call(action, Object.assign({ bookId: target }, params));
  if (result.plan && !doc.acceptForce(result.plan, target) && target === book.currentId()) doc.sync().catch(() => {});
  return result;
}

let freshOrderId = "";

async function placeOrder(info, expectedItems = getBasket(), bookId = book.currentId()) {
  const result = await changePlan("placeOrder", { info, expectedItems }, bookId);
  const order = normalizeOrder(result.order || (result.plan && result.plan.order));
  if (order && result.created) freshOrderId = order.id;
  return order;
}

function takeFreshOrder(id) {
  const fresh = !!freshOrderId && freshOrderId === id;
  if (fresh) freshOrderId = "";
  return fresh;
}

async function updateOrder(info, order = getOrder(), bookId = book.currentId()) {
  if (!order) throw new Error("这张点菜单已经撤掉了");
  const result = await changePlan("changeOrder", { info, orderId: order.id, revision: order.revision }, bookId);
  return normalizeOrder(result.order || (result.plan && result.plan.order));
}

function finishOrder(order, input, expectedItems, acceptChanges, bookId) {
  return changePlan("finishOrder", { orderId: order.id, revision: order.revision, input, expectedItems, acceptChanges }, bookId);
}

async function cancelOrder(order = getOrder(), bookId = book.currentId()) {
  if (!order) return;
  await changePlan("cancelOrder", { orderId: order.id, revision: order.revision }, bookId);
}

function orderStatus(bookId, orderId) {
  return api.call("orderStatus", { bookId, orderId });
}

function restorePlan(backup, bookId) {
  return changePlan("restorePlan", { backup }, bookId);
}

// ---------- 买菜清单 ----------

function getPlan() {
  return clone(doc.current());
}

function toggleChecked(key, value = doc.current().checked[key] ? null : true) {
  doc.write(
    (p) => {
      if (value) p.checked[key] = value;
      else delete p.checked[key];
    },
    (_) => ({ [`checked.${key}`]: value ? _.set(value) : _.remove() })
  );
}

function rememberCheckedAmounts(rows) {
  const checked = doc.current().checked;
  const values = rows.filter((row) => checked[row.key] === true && row.checkValue && row.checkValue !== true);
  if (!values.length) return;
  const amounts = Object.fromEntries(values.map((row) => [row.key, row.checkValue]));
  doc.change(
    (p) => values.forEach((row) => { p.checked[row.key] = row.checkValue; }),
    (bookId) => api.call("rememberShoppingAmounts", { bookId, amounts })
  );
}

function toggleShoppingOverride(key) {
  const on = !doc.current().shoppingOverrides[key];
  doc.write(
    (p) => {
      if (on) p.shoppingOverrides[key] = true;
      else delete p.shoppingOverrides[key];
    },
    (_) => ({ [`shoppingOverrides.${key}`]: on ? true : _.remove() })
  );
}

function addExtra(name) {
  const key = `x${newId()}`;
  const extra = { name, createdAt: Date.now() };
  doc.write(
    (p) => {
      p.extras[key] = extra;
    },
    (_) => ({ [`extras.${key}`]: _.set(extra) })
  );
}

function removeExtra(key) {
  doc.write(
    (p) => {
      delete p.extras[key];
      delete p.checked[key];
    },
    (_) => ({ [`extras.${key}`]: _.remove(), [`checked.${key}`]: _.remove() })
  );
}

// 计算并刷新自定义 TabBar 角标：
// - 点笺（index 1）：存在任意一份已下单点笺时，显示高级黑棕色「已点」角标
// - 买菜（index 2）：存在任意一份已下单点笺时，汇总全部点笺的待买食材数量显示角标；全部取消或买齐后消失
// - 私厨（index 4）：家庭加入申请红点
function computeTabState(value) {
  const p = value || doc.current();
  const orders = p.orders || (p.order ? [p.order] : []);
  const hasOrders = orders.length > 0;
  let shoppingBadge = "";
  if (hasOrders) {
    const merged = getAllOrderItems(p);
    const dishes = store.listDishes();
    const planned = dishes.filter((d) => merged[d._id]).map((dish) => ({ dish, qty: merged[dish._id] }));
    const shopping = buildShoppingList(planned, p.checked, p.extras, pantry.getItems(), p.shoppingOverrides);
    const unbought = Math.max(0, shopping.total - shopping.done);
    if (unbought > 0) shoppingBadge = unbought > 99 ? "99+" : String(unbought);
  }
  return {
    orderedBadge: hasOrders,
    shoppingBadge,
    mineDot: book.requestCount() > 0,
  };
}

function syncTabBar(page, selectedIndex, value) {
  const target = page || (typeof getCurrentPages === "function" && getCurrentPages().slice(-1)[0]);
  if (!target || typeof target.getTabBar !== "function") return;
  const bar = target.getTabBar();
  if (!bar) return;
  const next = computeTabState(value);
  if (typeof selectedIndex === "number") next.selected = selectedIndex;
  bar.setData(next);
}

function updateBadge(value) {
  syncTabBar(null, undefined, value);
}

module.exports = {
  getVersion: doc.getVersion,
  sync: doc.sync,
  whenFresh: doc.whenFresh,
  syncIfStale: doc.syncIfStale,
  getBasket,
  getCount,
  getOrders,
  getOrder,
  getAllOrderItems,
  takeFreshOrder,
  add,
  addMany,
  remove,
  drop,
  dropMany,
  finishOrder,
  clear,
  placeOrder,
  updateOrder,
  cancelOrder,
  orderStatus,
  restorePlan,
  getPlan,
  toggleChecked,
  rememberCheckedAmounts,
  toggleShoppingOverride,
  addExtra,
  removeExtra,
  syncTabBar,
  updateBadge: () => updateBadge(),
};
