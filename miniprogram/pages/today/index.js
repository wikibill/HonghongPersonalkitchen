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
  return ticket.items.map((i) => ({ name: i.name, right: `×${i.qty}`, tag: i.added ? "加" : "" }));
}

Page({
  data: {
    stage: "empty",
    items: [],
    count: 0,
    slowText: "",
    ticket: null,
    overdue: "",
    cooking: null,
    shared: false,
    broken: {},
    stampIn: false,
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
        const order = planService.getOrder();
        if (!order || order.id !== orderId) {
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
    const planned = dishes.filter((d) => plan.items[d._id]).map((dish) => ({ dish, qty: plan.items[dish._id] }));
    const stage = plan.order && planned.length ? "ordered" : planned.length ? "picking" : "empty";
    if (stage !== "ordered") cookSession.clear();
    this.order = plan.order;
    this.orderBookId = bookService.currentId();
    const ticket = stage === "ordered" ? ticketOf(plan.order, planned) : null;
    const fresh = !!ticket && planService.takeFreshOrder(plan.order.id);
    const overdue = ticket && ticket.date < dateValue(Date.now()) ? `${ticket.dateText.split(" ")[0]}的${ticket.meal}做了吗？` : "";
    this.setData({
      stage,
      items: planned.map(rowOf),
      count: planned.reduce((sum, p) => sum + p.qty, 0),
      slowText: slowestText(planned),
      ticket,
      overdue,
      cooking: stage === "ordered" ? cookSession.progress(plan.items, plan.order) : null,
      shared: bookService.isShared(),
    });
    if (fresh) this.playStamp();
    if (ticket) this.prepareCard();
  },

  playStamp() {
    this.setData({ stampIn: true });
    setTimeout(() => ui.buzz("medium"), STAMP_HIT_MS);
    setTimeout(() => this.setData({ stampIn: false }), 1000);
  },

  onGoCheckout() {
    wx.navigateTo({ url: "/pages/checkout/index" });
  },

  onGoShopping() {
    wx.switchTab({ url: "/pages/shopping/index" });
  },

  onEditOrder() {
    wx.navigateTo({ url: "/pages/checkout/index?edit=1" });
  },

  async onCancelOrderAll() {
    const plan = planService.getPlan();
    const order = this.order;
    const bookId = this.orderBookId || bookService.currentId();
    if (!order && !this.data.items.length) return;
    const ok = await ui.confirm({
      title: "取消本次点单？",
      content: "取消后将清空本顿已选菜品和买菜清单。",
      confirmText: "取消点单",
      danger: true,
    });
    if (!ok) return;
    try {
      await planService.clear(plan, bookId);
      cookSession.clear(order, bookId);
      planService.syncTabBar(this, 1);
      ui.toast("已取消点单");
    } catch (err) {
      await ui.alert("没取消成", ui.errorText(err));
      await planService.sync().catch(() => {});
    }
    return this.refresh();
  },

  async onCancelOrder() {
    const order = this.order;
    const bookId = this.orderBookId;
    if (!order) return;
    const ok = await ui.confirm({
      title: "撤掉这张点菜单？",
      content: `点的菜还在菜篮里，改好了可以再下单，编号还是这个。${this.data.cooking ? "一起做的进度会清掉。" : ""}`,
      confirmText: "撤单",
      danger: true,
    });
    if (!ok) return;
    try {
      await planService.cancelOrder(order, bookId);
      cookSession.clear(order, bookId);
    } catch (err) {
      await ui.alert("没撤成", ui.errorText(err));
      await planService.sync().catch(() => {});
    }
    return this.refresh();
  },

  onStartCook() {
    if (!planService.getOrder()) {
      ui.toast("先下单，再开始做");
      return;
    }
    wx.navigateTo({ url: "/pages/cook/index?from=basket" });
  },

  onOpenOrders() {
    wx.navigateTo({ url: "/pages/orders/index" });
  },

  async onDropCooking() {
    const ok = await ui.confirm({
      title: "不接着做了？",
      content: "做到哪一步、计时这些进度会清掉，菜还在菜篮里。",
      confirmText: "不做了",
    });
    if (!ok) return;
    cookSession.clear(this.order, this.orderBookId);
    return this.refresh();
  },

  onFinishMeal() {
    if (this.order) wx.navigateTo({ url: `/pages/meal/index?orderId=${encodeURIComponent(this.order.id)}` });
  },

  onOverdueDone() {
    if (this.order) wx.navigateTo({ url: `/pages/meal/index?date=${this.data.ticket.date}&orderId=${encodeURIComponent(this.order.id)}` });
  },

  ticketData(stampText) {
    const t = this.data.ticket;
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

  onSaveImage() {
    if (!this.data.ticket) return Promise.resolve();
    return ticketUtil.shareTicket(this, this.ticketData("已下单"));
  },

  prepareCard() {
    const data = this.ticketData("已下单");
    const key = JSON.stringify(data);
    if (key === this.cardKey) return this.cardPromise;
    this.cardKey = key;
    this.cardImage = "";
    this.cardPromise = ticketUtil
      .getCanvas(this)
      .then((canvas) => ticketUtil.cardImage(canvas, data))
      .then((path) => {
        if (this.cardKey === key) this.cardImage = path;
        return path;
      })
      .catch(() => "");
    return this.cardPromise;
  },

  onShareAppMessage() {
    const ticket = this.data.ticket;
    const book = `?book=${bookService.currentId()}`;
    if (!ticket) return { title: "鸿鸿小私厨：今天吃什么", path: `/pages/menu/index${book}` };
    const share = { title: shareTitle(ticket), path: `/pages/today/index${book}&orderId=${encodeURIComponent(ticket.id)}` };
    if (this.cardImage) return Object.assign({ imageUrl: this.cardImage }, share);
    return Object.assign({}, share, {
      promise: this.prepareCard().then((imageUrl) => (imageUrl ? Object.assign({ imageUrl }, share) : share)),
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
