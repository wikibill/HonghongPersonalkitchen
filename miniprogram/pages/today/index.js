const dishService = require("../../services/dish");
const bookService = require("../../services/book");
const planService = require("../../services/plan");
const cookSession = require("../../services/cook-session");
const ui = require("../../utils/ui");
const ticketUtil = require("../../utils/ticket");
const { dateValue } = require("../../utils/log");
const { slowestText, ticketOf, shareTitle } = require("../../utils/order");

const STAMP_HIT_MS = 520;

function rowOf({ dish, qty }) {
  return {
    _id: dish._id,
    name: dish.name,
    cover: dish.coverThumb || dish.cover,
    initial: dish.name.slice(0, 1),
    meta: dish.duration > 0 ? `${dish.duration} 分钟` : "",
    qty,
  };
}

function ticketItems(ticket) {
  return ticket.items.map((i) => ({ name: i.name, right: `×${i.qty}`, tag: "" }));
}

Page({
  data: {
    stage: "empty",
    tickets: [],
    items: [],
    count: 0,
    slowText: "",
    shared: false,
    broken: {},
  },

  onLoad(options = {}) {
    if (options.book) {
      this.openingShare = this.openSharedOrder(options).finally(() => { this.openingShare = null; });
      return this.openingShare;
    }
  },

  async openSharedOrder({ book, orderId }) {
    try {
      await bookService.openShared(book);
      if (bookService.currentId() !== book && orderId) {
        await bookService.refresh();
        await bookService.openShared(book);
      }
      if (orderId && bookService.currentId() === book) {
        await planService.sync();
        const found = planService.getOrder(orderId);
        if (!found) {
          const result = await planService.orderStatus(book, orderId);
          if (result.status === "served") {
            wx.navigateTo({ url: `/pages/orders/index?mealId=${encodeURIComponent(result.mealId)}` });
          } else if (result.status === "gone") {
            await ui.alert("这张点菜单已结束", "它已经撤掉了，或者相关记录已删除。");
          }
        }
      } else if (orderId) {
        await ui.alert("打不开点菜单", "加入这本小本本后就能看到了。");
      }
    } catch (err) {
      await ui.alert("没打开点菜单", ui.errorText(err));
    }
    return this.refresh();
  },

  onShow() {
    planService.syncTabBar(this, 1);
    bookService.updateDot();
    if (this.openingShare) return this.openingShare;
    this.refresh();
    dishService.refreshIfStale().then((changed) => {
      if (changed) this.refresh();
    });
  },

  async onPullDownRefresh() {
    this.setData({ broken: {} });
    try {
      await dishService.sync();
    } catch (err) {
      ui.showError(err);
    }
    await this.refresh();
    wx.stopPullDownRefresh();
  },

  async refresh() {
    let dishes = [];
    try {
      dishes = await dishService.listDishes();
    } catch (err) {
      ui.toast(ui.errorText(err));
    }
    const plan = planService.getPlan();
    const orders = plan.orders || [];
    const todayIso = dateValue(Date.now());
    this.ordersById = {};
    this.orderBookId = bookService.currentId();

    const tickets = orders
      .map((order) => {
        const orderItems = order.items || {};
        const planned = dishes.filter((d) => orderItems[d._id]).map((dish) => ({ dish, qty: orderItems[dish._id] }));
        if (!planned.length) return null;
        this.ordersById[order.id] = order;
        const t = ticketOf(order, planned);
        const fresh = planService.takeFreshOrder(order.id);
        const overdue = t.date < todayIso ? `${t.dateText.split(" ")[0]}的${t.meal}做了吗？` : "";
        const cooking = cookSession.progress(orderItems, order);
        return Object.assign({}, t, { fresh, overdue, cooking });
      })
      .filter(Boolean);

    if (!tickets.length) cookSession.clear();

    const draftPlanned = dishes.filter((d) => plan.items[d._id]).map((dish) => ({ dish, qty: plan.items[dish._id] }));
    const stage = tickets.length ? "ordered" : draftPlanned.length ? "picking" : "empty";

    this.setData({
      stage,
      tickets,
      items: draftPlanned.map(rowOf),
      count: draftPlanned.reduce((sum, p) => sum + p.qty, 0),
      slowText: slowestText(draftPlanned),
      shared: bookService.isShared(),
    });
    planService.syncTabBar(this, 1);

    if (tickets.some((t) => t.fresh)) {
      setTimeout(() => ui.buzz("medium"), STAMP_HIT_MS);
    }
    if (tickets.length) this.prepareCard(tickets[tickets.length - 1]);
  },

  orderFor(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    if (id && this.ordersById && this.ordersById[id]) return this.ordersById[id];
    const list = Object.values(this.ordersById || {});
    return list.length ? list[list.length - 1] : null;
  },

  ticketFor(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    const list = this.data.tickets || [];
    if (id) return list.find((t) => t.id === id) || null;
    return list.length ? list[list.length - 1] : null;
  },

  onGoCheckout() {
    wx.navigateTo({ url: "/pages/checkout/index" });
  },

  onGoShopping() {
    wx.switchTab({ url: "/pages/shopping/index" });
  },

  onEditOrder(e) {
    const order = this.orderFor(e);
    if (!order) return;
    wx.navigateTo({ url: `/pages/checkout/index?edit=1&orderId=${encodeURIComponent(order.id)}` });
  },

  async onCancelOrderAll(e) {
    const order = this.orderFor(e);
    const bookId = this.orderBookId || bookService.currentId();
    if (!order) return;
    const isLast = (this.data.tickets || []).length <= 1;
    const ok = await ui.confirm({
      title: "取消这份点单？",
      content: isLast ? "取消后将移除本份点笺，并清空买菜清单角标。" : "取消后仅移除这份点笺，其他点笺不受影响。",
      confirmText: "取消点单",
      danger: true,
    });
    if (!ok) return;
    try {
      await planService.cancelOrder(order, bookId);
      cookSession.clear(order, bookId);
      planService.syncTabBar(this, 1);
      ui.toast("已取消点单");
    } catch (err) {
      await ui.alert("没取消成", ui.errorText(err));
      await planService.sync().catch(() => {});
    }
    return this.refresh();
  },

  onStartCook(e) {
    const order = this.orderFor(e);
    if (!order) {
      ui.toast("先下单，再开始做");
      return;
    }
    wx.navigateTo({ url: `/pages/cook/index?from=basket&orderId=${encodeURIComponent(order.id)}` });
  },

  onOpenOrders() {
    wx.navigateTo({ url: "/pages/orders/index" });
  },

  async onDropCooking(e) {
    const order = this.orderFor(e);
    const ok = await ui.confirm({
      title: "不接着做了？",
      content: "做到哪一步、计时这些进度会清掉，点菜单还在。",
      confirmText: "不做了",
    });
    if (!ok) return;
    cookSession.clear(order, this.orderBookId);
    return this.refresh();
  },

  onFinishMeal(e) {
    const order = this.orderFor(e);
    if (order) wx.navigateTo({ url: `/pages/meal/index?orderId=${encodeURIComponent(order.id)}` });
  },

  onOverdueDone(e) {
    const t = this.ticketFor(e);
    if (t) wx.navigateTo({ url: `/pages/meal/index?date=${t.date}&orderId=${encodeURIComponent(t.id)}` });
  },

  ticketData(t, stampText) {
    const notes = [`共 ${t.count} 道菜 ${t.portions} 份`];
    if (t.slowText) notes.push(t.slowText);
    if (t.flavorsText) notes.push(`口味：${t.flavorsText}`);
    if (t.note) notes.push(`备注：${t.note}`);
    return {
      title: "点菜单",
      cardTitle: `点菜单 ${t.noText} · ${t.meal}`,
      noText: t.noText,
      lines: [`${t.dateText} · ${t.meal}`].concat(t.peopleText ? [t.peopleText] : []),
      items: ticketItems(t),
      notes,
      stamp: stampText,
    };
  },

  onSaveImage(e) {
    const t = this.ticketFor(e);
    if (!t) return Promise.resolve();
    return ticketUtil.shareTicket(this, this.ticketData(t, "已下单"));
  },

  prepareCard(t) {
    if (!t) return Promise.resolve("");
    this.cardKeys = this.cardKeys || {};
    this.cardImages = this.cardImages || {};
    this.cardPromises = this.cardPromises || {};
    const data = this.ticketData(t, "已下单");
    const key = JSON.stringify(data);
    if (key === this.cardKeys[t.id]) return this.cardPromises[t.id];
    this.cardKeys[t.id] = key;
    this.cardImages[t.id] = "";
    this.cardPromises[t.id] = ticketUtil
      .getCanvas(this)
      .then((canvas) => ticketUtil.cardImage(canvas, data))
      .then((path) => {
        if (this.cardKeys[t.id] === key) this.cardImages[t.id] = path;
        return path;
      })
      .catch(() => "");
    return this.cardPromises[t.id];
  },

  onShareAppMessage(res) {
    const id = res && res.target && res.target.dataset && res.target.dataset.id;
    const list = this.data.tickets || [];
    const ticket = (id && list.find((t) => t.id === id)) || list[list.length - 1];
    const book = `?book=${bookService.currentId()}`;
    if (!ticket) return { title: "鸿鸿小私厨：今天吃什么", path: `/pages/menu/index${book}` };
    const share = { title: shareTitle(ticket), path: `/pages/today/index${book}&orderId=${encodeURIComponent(ticket.id)}` };
    const cached = this.cardImages && this.cardImages[ticket.id];
    if (cached) return Object.assign({ imageUrl: cached }, share);
    return Object.assign({}, share, {
      promise: this.prepareCard(ticket).then((imageUrl) => (imageUrl ? Object.assign({ imageUrl }, share) : share)),
    });
  },

  onCoverError(e) {
    this.setData({ broken: Object.assign({}, this.data.broken, { [e.currentTarget.dataset.src]: true }) });
    ui.photoHint();
  },

  onOpenDish(e) {
    wx.navigateTo({ url: `/pages/dish-detail/index?id=${e.currentTarget.dataset.id}` });
  },

  onGoMenu() {
    wx.switchTab({ url: "/pages/menu/index" });
  },
});
