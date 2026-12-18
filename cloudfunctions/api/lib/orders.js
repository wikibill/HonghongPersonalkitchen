// 支持同一本同时存在多份独立的「点笺」（plan.orders）：
// - plan.items 仅作为菜单页当前的待下单草稿车；确认下单后生成一份锁定点笺追加进 plan.orders，同时清空 plan.items，方便立刻再点第二份。
// - 兼容旧版单份 plan.order 字段（自动归入 orders 数组，并保持 plan.order 指向最新一份）。
const {
  db, _, fail, hash, randomId, writing, isCollectionMissing, findOne, countOf, scopeOf, belongs, planId, present, memberBook, runBookWrite,
} = require("./common");
const { bookOf } = require("./photos");

const MEALS = ["早饭", "午饭", "晚饭", "夜宵"];
const ID = /^[\w-]{1,64}$/;
const text = (value, length) => (typeof value === "string" ? value.trim().slice(0, length) : "");
const record = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
const validId = (id) => typeof id === "string" && ID.test(id) && !(id in Object.prototype);
const qtyOf = (value) => (Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0);

function basketOf(value) {
  return Object.fromEntries(Object.entries(record(value)).filter(([id, qty]) => validId(id) && qtyOf(qty)).map(([id, qty]) => [id, Number(qty)]));
}

function sameBasket(a, b) {
  return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((id) => a[id] === b[id]);
}

function orderOf(value) {
  if (!value || !qtyOf(value.no)) return null;
  return Object.assign({}, value, {
    id: validId(value.id) ? value.id : `legacy-${Number(value.no)}-${Number(value.orderedAt) || 0}`,
    revision: qtyOf(value.revision) || 1,
    items: basketOf(value.items),
  });
}

function ordersOf(plan) {
  const p = record(plan);
  if (Array.isArray(p.orders)) {
    return p.orders.map(orderOf).filter(Boolean);
  }
  const single = orderOf(p.order);
  return single ? [single] : [];
}

function draftItemsOf(plan) {
  const p = record(plan);
  // 兼容旧版单单数据：若还没有 orders 数组但已有 order，旧 plan.items 属于那份旧单，不能残留进新草稿车
  if (!Array.isArray(p.orders) && orderOf(p.order)) return {};
  return basketOf(p.items);
}
function mergeOrderItems(orders, draftItems) {
  const merged = Object.assign({}, basketOf(draftItems));
  for (const order of orders) {
    for (const [id, qty] of Object.entries(basketOf(order.items))) {
      merged[id] = (merged[id] || 0) + qty;
    }
  }
  return merged;
}

function readDate(value) {
  const date = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
  const stamp = Date.parse(`${date}T12:00:00Z`);
  if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0, 10) !== date) {
    throw fail("BAD_INPUT", "请选择有效的日期");
  }
  return date;
}

function fields(value) {
  const info = record(value);
  return {
    date: readDate(info.date),
    meal: MEALS.includes(info.meal) ? info.meal : "晚饭",
    flavors: [...new Set((Array.isArray(info.flavors) ? info.flavors : []).map((f) => text(f, 10)).filter(Boolean))].slice(0, 8),
    note: text(info.note, 40),
    orderedBy: text(info.orderedBy, 10),
    cook: text(info.cook, 10),
  };
}

function currentRef(transaction, book) {
  return transaction.collection("plans").doc(planId(book, "current"));
}

function findOrderIn(plan, orderId, revision) {
  const list = ordersOf(plan);
  const idx = list.findIndex((o) => o.id === orderId);
  if (idx < 0) throw fail("ORDER_GONE", "这张点菜单已经撤掉或开饭了");
  const order = list[idx];
  if (revision !== undefined && order.revision !== revision) {
    throw fail("ORDER_CHANGED", "家人刚改过这张点菜单，请重新确认");
  }
  return { list, idx, order };
}

async function lastMealNo(book) {
  try {
    const res = await db.collection("meals").where(scopeOf(book)).orderBy("no", "desc").limit(1).get();
    return qtyOf(res.data[0] && res.data[0].no);
  } catch (err) {
    if (isCollectionMissing(err)) return 0;
    throw err;
  }
}

// 确认下单：把当前草稿车 plan.items 封装为一份新的锁定点笺追加进 plan.orders，并清空 plan.items 以支持继续点下一份
async function placeOrder(ctx, { bookId, info, expectedItems }) {
  const book = await memberBook(ctx, bookId);
  const last = await lastMealNo(book);
  return writing("plans", () => db.runTransaction(async (transaction) => {
    const ref = currentRef(transaction, book);
    const plan = (await ref.get()).data || {};
    const items = draftItemsOf(plan);
    if (!Object.keys(items).length) throw fail("EMPTY_BASKET", "菜篮是空的，先去点几道菜");
    if (!sameBasket(items, basketOf(expectedItems))) {
      throw fail("BASKET_CHANGED", "菜篮刚变了，请重新确认要下单的菜");
    }
    const existing = ordersOf(plan);
    const maxOrderNo = existing.reduce((m, o) => Math.max(m, qtyOf(o.no)), 0);
    const order = Object.assign(fields(info), {
      id: randomId("o"),
      revision: 1,
      no: Math.max(last, qtyOf(plan.lastMealNo), maxOrderNo) + 1,
      items,
      orderedAt: Date.now(),
    });
    const nextOrders = existing.concat(order);
    const now = Date.now();
    await ref.update({
      data: {
        items: _.remove(),
        orders: _.set(nextOrders),
        order: _.set(order),
        updatedAt: now,
      },
    });
    const nextPlan = Object.assign({}, plan, { items: {}, orders: nextOrders, order });
    return { plan: present(nextPlan), order, created: true };
  }));
}

async function changeOrder(ctx, { bookId, orderId, revision, info }) {
  const book = await memberBook(ctx, bookId);
  return db.runTransaction(async (transaction) => {
    const ref = currentRef(transaction, book);
    const plan = (await ref.get()).data || {};
    const { list, idx, order: current } = findOrderIn(plan, orderId, revision);
    const updated = Object.assign({}, current, fields(info), { revision: current.revision + 1 });
    const nextOrders = list.slice();
    nextOrders[idx] = updated;
    const latest = nextOrders[nextOrders.length - 1];
    await ref.update({
      data: {
        orders: _.set(nextOrders),
        order: _.set(latest),
        updatedAt: Date.now(),
      },
    });
    return { plan: present(Object.assign({}, plan, { orders: nextOrders, order: latest })), order: updated };
  });
}

// 取消指定的一份点笺：直接从 plan.orders 中移除；若全部点笺都取消且草稿车为空，一并清空买菜勾选与临时项，让买菜角标立即归零
async function cancelOrder(ctx, { bookId, orderId, revision }) {
  const book = await memberBook(ctx, bookId);
  return db.runTransaction(async (transaction) => {
    const ref = currentRef(transaction, book);
    const plan = (await ref.get()).data || {};
    const { list, idx } = findOrderIn(plan, orderId, revision);
    const nextOrders = list.filter((_, i) => i !== idx);
    const latest = nextOrders.length ? nextOrders[nextOrders.length - 1] : null;
    const now = Date.now();
    const patch = {
      orders: _.set(nextOrders),
      order: latest ? _.set(latest) : _.remove(),
      updatedAt: now,
    };
    const nextPlan = Object.assign({}, plan, { items: draftItemsOf(plan), orders: nextOrders, order: latest });
    if (!nextOrders.length && !Object.keys(draftItemsOf(plan)).length) {
      patch.items = _.remove();
      patch.checked = _.set({});
      patch.extras = _.set({});
      patch.shoppingOverrides = _.set({});
      nextPlan.items = {};
      nextPlan.checked = {};
      nextPlan.extras = {};
      nextPlan.shoppingOverrides = {};
    }
    await ref.update({ data: patch });
    return { plan: present(nextPlan) };
  });
}

async function editBasket(ctx, { bookId, operation, ids, expectedItems, orderId }) {
  const book = await memberBook(ctx, bookId);
  return writing("plans", () => db.runTransaction(async (transaction) => {
    const ref = currentRef(transaction, book);
    const plan = (await ref.get()).data || {};
    const items = basketOf(plan.items);
    if (operation === "clear") {
      if (!sameBasket(items, basketOf(expectedItems))) {
        throw fail("BASKET_CHANGED", "家人刚改过菜篮，请重新确认要清空的内容");
      }
      const nextOrders = orderId ? ordersOf(plan).filter((o) => o.id !== orderId) : ordersOf(plan);
      const latest = nextOrders.length ? nextOrders[nextOrders.length - 1] : null;
      const next = { items: {}, orders: nextOrders, order: latest };
      const patch = {
        items: _.remove(),
        orders: _.set(nextOrders),
        order: latest ? _.set(latest) : _.remove(),
        updatedAt: Date.now(),
      };
      if (!nextOrders.length) {
        next.checked = {};
        next.extras = {};
        next.shoppingOverrides = {};
        patch.checked = _.set({});
        patch.extras = _.set({});
        patch.shoppingOverrides = _.set({});
      }
      if (plan._id) await ref.update({ data: patch });
      return { plan: present(Object.assign({}, plan, next)) };
    }
    if (!["removeOne", "drop"].includes(operation) || !Array.isArray(ids) || !ids.every(validId)) {
      throw fail("BAD_INPUT", "没有要拿掉的菜");
    }
    if (!plan._id) return { plan: {} };
    for (const id of new Set(ids)) {
      if (operation === "removeOne" && items[id] > 1) items[id] -= 1;
      else delete items[id];
    }
    await ref.update({ data: { items: _.set(items), updatedAt: Date.now() } });
    return { plan: present(Object.assign({}, plan, { items })) };
  }));
}

async function rememberShoppingAmounts(ctx, { bookId, amounts }) {
  const book = await memberBook(ctx, bookId);
  return db.runTransaction(async (transaction) => {
    const ref = currentRef(transaction, book);
    const plan = (await ref.get()).data || {};
    const checked = record(plan.checked);
    const patch = {};
    for (const [key, value] of Object.entries(record(amounts))) {
      if (/^i[a-z0-9]+$/.test(key) && checked[key] === true && value && Array.isArray(value.amounts) && Array.isArray(value.texts)) {
        patch[`checked.${key}`] = _.set(value);
        checked[key] = value;
      }
    }
    if (Object.keys(patch).length) await ref.update({ data: Object.assign(patch, { updatedAt: Date.now() }) });
    return { plan: present(plan) };
  });
}

const mealIdOf = (bookId, orderId) => `meal-${hash(`${bookId}:${orderId}`).slice(0, 32)}`;

async function orderStatus(ctx, { bookId, orderId }) {
  const book = await memberBook(ctx, bookId);
  if (!validId(orderId)) throw fail("BAD_INPUT", "没找到这张点菜单");
  const plan = await findOne("plans", planId(book, "current"));
  if (ordersOf(plan).some((o) => o.id === orderId)) return { status: "active" };
  const meal = await findOne("meals", mealIdOf(bookId, orderId));
  if (belongs(book, meal) && await countOf("cook_logs", _.and([scopeOf(book), { mealId: meal._id }]))) {
    return { status: "served", mealId: meal._id };
  }
  return { status: "gone" };
}

function selectedDishes(value) {
  const list = Array.isArray(value) ? value : [];
  if (!list.length) throw fail("BAD_INPUT", "勾上这顿做了的菜");
  const ids = new Set();
  return list.map((dish) => {
    const { dishId, qty, rating } = record(dish);
    if (!validId(dishId) || !qtyOf(qty) || ids.has(dishId)) throw fail("BAD_INPUT", "做了哪些菜或者份数有误，请重新选一下");
    ids.add(dishId);
    return { dishId, qty: Number(qty), rating: Math.min(5, qtyOf(rating)) };
  });
}

const OPTIONAL_NOTE = /^(?:可选|可不放|可不加|可省略|备用)$/;
const PREP_NOTE = /^(?:洗净|沥干|擦干|焯水|解冻|切(?:成)?(?:薄片|厚片|片|丝|条|段|小块|块|小丁|丁|末|碎)|剁碎|拍碎)(?:备用)?$/;
const ingredientText = (value) => (value == null ? "" : String(value).trim());

function shoppingKey(name) {
  let depth = 0;
  const normalized = name.replace(/\(/g, "（").replace(/\)/g, "）")
    .replace(/(\s*)（([^（）]*)）|[（）]|\s+/g, (match, spaces, note) => {
      if (note !== undefined) {
        if (depth > 0) return match;
        const qualifier = note.split(/[，,、；;]/).map((part) => part.trim())
          .filter((part) => part && !OPTIONAL_NOTE.test(part) && !PREP_NOTE.test(part)).join("，");
        return qualifier ? `（${qualifier}）` : spaces;
      }
      if (match === "（") depth += 1;
      if (match === "）") depth = Math.max(0, depth - 1);
      return match;
    }).trim();
  let hash = 5381;
  for (let i = 0; i < normalized.length; i++) hash = ((hash << 5) + hash + normalized.charCodeAt(i)) | 0;
  const prefix = /[（）]/.test(normalized) ? "i0" : "i";
  return prefix + (hash >>> 0).toString(36);
}

function ingredientAmount(value) {
  if (/^\d+(\.\d+)?$/.test(value)) return parseFloat(value);
  const parts = /^(\d+)\/(\d+)$/.exec(value);
  return parts && Number(parts[2]) > 0 ? Number(parts[1]) / Number(parts[2]) : null;
}

function ingredientUsage(recipes, portions) {
  const usage = new Map();
  for (const recipe of recipes) {
    const ingredients = Array.isArray(recipe.ingredients) ? recipe.ingredients : [];
    for (const ingredient of ingredients) {
      const name = ingredientText(ingredient && ingredient.name);
      if (!name) continue;
      const key = shoppingKey(name);
      if (!usage.has(key)) usage.set(key, { amounts: new Map(), texts: new Set() });
      const { amounts, texts } = usage.get(key);
      const unit = ingredientText(ingredient.unit);
      const amount = ingredientText(ingredient.amount);
      const number = ingredientAmount(amount);
      const sum = number === null ? null : (amounts.get(unit) || 0) + number * portions[recipe._id];
      if (Number.isFinite(sum)) amounts.set(unit, sum);
      else if (amount || unit) texts.add(`${amount}${unit}`);
    }
  }
  return usage;
}

async function deductPurchases(transaction, book, checked, recipes, dishes, remainingItems) {
  const portions = Object.fromEntries(dishes.map(({ dishId, qty }) => [dishId, qty]));
  const used = [...ingredientUsage(recipes, portions)].filter(([key]) => checked[key]);
  if (!used.length) return null;
  let remaining;
  if (used.some(([key]) => checked[key] === true)) {
    const known = new Map(recipes.map((recipe) => [recipe._id, recipe]));
    const rows = await Promise.all(Object.keys(remainingItems).map(async (id) => (
      known.get(id) || (await transaction.collection("dishes").doc(id).get()).data
    )));
    remaining = ingredientUsage(rows.filter((row) => belongs(book, row)), remainingItems);
  }
  const next = Object.assign({}, checked);
  for (const [key, consumed] of used) {
    const saved = checked[key];
    let amounts;
    let texts;
    if (saved === true) {
      const need = remaining.get(key);
      amounts = need ? Array.from(need.amounts, ([unit, amount]) => ({ unit, amount })) : [];
      texts = need ? [...need.texts] : [];
    } else {
      if (!Array.isArray(saved.amounts) || !Array.isArray(saved.texts)) continue;
      amounts = saved.amounts.flatMap((line) => {
        if (!line || typeof line.unit !== "string" || !Number.isFinite(line.amount) || line.amount < 0) return [];
        const usedAmount = consumed.amounts.get(line.unit) || 0;
        if (!usedAmount) return [line];
        const amount = line.amount - usedAmount;
        return amount > line.amount * Number.EPSILON * 4 ? [{ unit: line.unit, amount }] : [];
      });
      texts = saved.texts;
    }
    texts = texts.filter((value) => !consumed.texts.has(value));
    if (amounts.length || texts.length) next[key] = { amounts, texts };
    else delete next[key];
  }
  return next;
}

async function finishOrder(ctx, { bookId, orderId, revision, input }) {
  const book = await memberBook(ctx, bookId);
  if (!validId(orderId)) throw fail("BAD_INPUT", "没有这张点菜单");
  const mealId = mealIdOf(bookId, orderId);
  await Promise.all(["meals", "cook_logs"].map((name) => writing(name, () => db.collection(name).limit(1).get())));
  return runBookWrite(ctx, bookId, async (transaction) => {
    const ref = currentRef(transaction, book);
    const mealRef = transaction.collection("meals").doc(mealId);
    const plan = (await ref.get()).data || {};
    const existing = (await mealRef.get()).data;
    if (belongs(book, existing)) return { meal: present(existing), logs: [], plan: present(plan), repeated: true };
    const { list, idx, order } = findOrderIn(plan, orderId, revision);
    const orderItems = basketOf(order.items);
    const details = record(input);
    const dishes = selectedDishes(details.dishes);
    if (dishes.some((dish) => (orderItems[dish.dishId] || 0) < dish.qty)) {
      throw fail("BASKET_REDUCED", "这份点菜单的菜品有变动，请重新确认");
    }
    const recipes = await Promise.all(dishes.map(async (dish) => {
      const res = await transaction.collection("dishes").doc(dish.dishId).get();
      if (!belongs(book, res.data)) throw fail("BASKET_REDUCED", "有菜谱已经删掉了，请重新确认");
      return res.data;
    }));
    const now = Date.now();
    const date = readDate(details.date);
    const cookedAt = Number(details.cookedAt);
    if (!Number.isFinite(cookedAt) || cookedAt <= 0) throw fail("BAD_INPUT", "请选择有效的日期");
    const photo = bookOf(details.photo) === bookId ? details.photo : "";
    const photoThumb = photo && bookOf(details.photoThumb) === bookId ? details.photoThumb : "";
    const nextOrders = list.filter((_, i) => i !== idx);
    const latest = nextOrders.length ? nextOrders[nextOrders.length - 1] : null;
    const remainingItems = mergeOrderItems(nextOrders, plan.items);
    const empty = !Object.keys(remainingItems).length;
    const checked = record(plan.checked);
    const remainingChecked = empty ? null : await deductPurchases(transaction, book, checked, recipes, dishes, remainingItems);
    const meal = {
      bookId, no: order.no, date, meal: MEALS.includes(details.meal) ? details.meal : order.meal,
      items: dishes.map(({ dishId, qty }, i) => ({ dishId, qty, dishName: recipes[i].name })),
      flavors: order.flavors || [], orderedBy: order.orderedBy || "", cook: text(details.cook, 10), note: text(details.note, 200),
      photo, photoThumb, createdAt: now, updatedAt: now,
    };
    const logs = dishes.map(({ dishId, qty, rating }, i) => ({
      bookId, dishId, dishName: recipes[i].name, cookedAt, rating, cook: meal.cook, mealId, mealQty: qty,
      createdAt: now + i, updatedAt: now,
    }));
    const savedLogs = logs.map((log, i) => Object.assign({ _id: `${mealId}-${i + 1}` }, present(log)));
    const logWrites = await Promise.allSettled(logs.map((log, i) =>
      transaction.collection("cook_logs").doc(savedLogs[i]._id).set({ data: log })
    ));
    const failedLog = logWrites.find((result) => result.status === "rejected");
    if (failedLog) throw failedLog.reason;
    await mealRef.set({ data: meal });
    const last = Math.max(qtyOf(plan.lastMealNo), Number(order.no));
    const next = Object.assign({}, plan, { orders: nextOrders, order: latest, shoppingOverrides: {}, lastMealNo: last });
    const patch = {
      orders: _.set(nextOrders),
      order: latest ? _.set(latest) : _.remove(),
      shoppingOverrides: _.set({}),
      lastMealNo: last,
      updatedAt: now,
    };
    if (empty) {
      next.checked = {};
      next.extras = Object.fromEntries(Object.entries(record(plan.extras)).filter(([key]) => !checked[key]));
      patch.checked = _.set(next.checked);
      patch.extras = _.set(next.extras);
    } else if (remainingChecked) {
      next.checked = remainingChecked;
      patch.checked = _.set(remainingChecked);
    }
    await ref.update({ data: patch });
    return { meal: Object.assign({ _id: mealId }, present(meal)), logs: savedLogs, plan: present(next), repeated: false };
  });
}

async function restorePlan(ctx, { bookId, backup }) {
  const book = await memberBook(ctx, bookId);
  const stored = record(backup);
  const items = basketOf(stored.items);
  const oldOrders = ordersOf(stored);
  const now = Date.now();
  const last = oldOrders.length ? await lastMealNo(book) : 0;
  return writing("plans", () => runBookWrite(ctx, bookId, async (transaction) => {
    const ref = currentRef(transaction, book);
    const plan = (await ref.get()).data || {};
    if (ordersOf(plan).length || [plan.items, plan.checked, plan.extras].some((value) => Object.keys(record(value)).length)) {
      return { restored: false, reason: "这本已有菜篮或买菜清单，保留了现在的内容" };
    }
    const extras = record(stored.extras);
    if (!Object.keys(items).length && !oldOrders.length && !Object.keys(extras).length) {
      return { restored: false, reason: "备份里没有待恢复的菜篮或采购项目" };
    }
    let nextNo = Math.max(last, qtyOf(plan.lastMealNo));
    const nextOrders = oldOrders.map((oldOrder) => {
      nextNo = Math.max(nextNo + 1, Number(oldOrder.no) || 0);
      return Object.assign(fields(oldOrder), {
        id: randomId("o"), revision: 1, orderedAt: now, no: nextNo,
        items: basketOf(oldOrder.items),
      });
    });
    const latest = nextOrders.length ? nextOrders[nextOrders.length - 1] : null;
    const next = {
      bookId, items, orders: nextOrders, order: latest, extras, checked: record(stored.checked),
      shoppingOverrides: record(stored.shoppingOverrides), createdAt: plan.createdAt || now, updatedAt: now,
      lastMealNo: qtyOf(plan.lastMealNo),
    };
    await ref.set({ data: next });
    return { restored: true, plan: present(next) };
  }));
}

module.exports = { actions: { placeOrder, changeOrder, cancelOrder, editBasket, rememberShoppingAmounts, orderStatus, finishOrder, restorePlan } };
