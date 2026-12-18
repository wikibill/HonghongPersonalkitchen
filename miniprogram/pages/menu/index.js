const dishService = require("../../services/dish");
const store = require("../../services/store");
const bookService = require("../../services/book");
const diagnose = require("../../services/diagnose");
const categoryService = require("../../services/category");
const planService = require("../../services/plan");
const ui = require("../../utils/ui");
const { closeSheet } = require("../../utils/sheet");
const { toCard, matchKeyword } = require("../../utils/dish");

const UNCATEGORIZED = "_none";

Page({
  data: {
    status: "loading",
    errorText: "",
    refreshing: false,
    categories: [],
    activeId: "",
    activeSection: null,
    flipAnim: "",
    scrollTop: 0,
    keyword: "",
    searchOpen: false,
    searching: false,
    searchResults: [],
    basket: {},
    basketCount: 0,
    flyers: [],
    basketByCat: {},
    ordered: false,
    orderedItems: {},
    showCart: false,
    cartClosing: false,
    cartItems: [],
    broken: {},
    book: { initial: "", shortName: "", family: false },
    showBooks: false,
  },

  async onLoad(options) {
    if (options && options.book) await bookService.openShared(options.book);
    await this.reload();
  },

  async reload() {
    await this.loadData();
    try {
      await dishService.refresh();
    } catch (err) {
      if (err.code === "NOT_MEMBER" && !this.lostReload) {
        this.lostReload = true;
        await this.reload();
        this.lostReload = false;
        return;
      }
      if (this.data.status === "ready") ui.toast(err.code === "NO_API" ? "云函数 api 尚未部署" : "网络异常，已展示本地缓存");
      return;
    }
    const nextCatVer = `${store.getVersion()}-${bookService.getVersion()}`;
    if (this.catalogVersion !== nextCatVer) await this.loadData();
    else if (this.allDishes) this.applyBasket(planService.getBasket());
    this.showBookNews();
  },

  async showBookNews() {
    if (this.showingNews) return;
    this.showingNews = true;
    const welcome = bookService.takeWelcome();
    if (welcome) {
      const ok = await ui.confirm({
        title: "家庭膳谱已就绪",
        content: `原有数据已归入「${welcome.name}」，可随时在左上角切回「大厨」。`,
        confirmText: "知道了",
        cancelText: "改名",
      });
      if (!ok) wx.navigateTo({ url: `/pages/book/index?id=${welcome.bookId}` });
    }
    const switched = await bookService.showNotices();
    this.showingNews = false;
    if (switched) this.reload();
  },

  onShow() {
    planService.syncTabBar(this, 0);
    // 回到菜单页时立即同步最新草稿车（下单后草稿车为空，确保 0 毫秒恢复全新「尚未点菜」状态）
    if (this.allDishes) {
      this.setData({ showCart: false, flyers: [] });
      this.applyBasket(planService.getBasket());
    }
    const nextCatVer = `${store.getVersion()}-${bookService.getVersion()}`;
    if (this.catalogVersion !== undefined && this.catalogVersion !== nextCatVer) {
      this.loadData();
    }
    bookService.updateDot();
    if (this.catalogVersion !== undefined) {
      dishService.refreshIfStale().then((changed) => {
        if (!changed) return;
        const latestCatVer = `${store.getVersion()}-${bookService.getVersion()}`;
        if (this.catalogVersion !== latestCatVer) this.loadData();
        else if (this.allDishes) this.applyBasket(planService.getBasket());
        this.showBookNews();
      });
    }
  },

  async onPullRefresh() {
    this.setData({ refreshing: true, broken: {} });
    try {
      await dishService.sync();
    } catch (err) {
      ui.showError(err);
    }
    await this.loadData();
    this.setData({ refreshing: false });
    this.showBookNews();
  },

  async loadData() {
    let categories;
    let dishes;
    try {
      [categories, dishes] = await Promise.all([categoryService.listCategories(), dishService.listDishes()]);
    } catch (err) {
      this.setData({ status: "error", errorText: ui.errorText(err) });
      return;
    }
    this.dataVersion = dishService.getVersion();
    this.catalogVersion = `${store.getVersion()}-${bookService.getVersion()}`;
    this.allDishes = dishes;
    const book = bookService.current();
    this.setData({ book: { initial: book.initial, shortName: book.shortName, family: book.family } });
    if (!categories.length && !dishes.length) {
      this.sectionsMap = {};
      this.sectionOrder = [];
      this.setData({ status: "welcome", categories: [], activeSection: null });
      this.applyBasket(planService.getBasket());
      return;
    }
    const known = {};
    const sections = categories.map((c) => {
      known[c._id] = true;
      return { _id: c._id, name: c.name, dishes: dishes.filter((d) => d.categoryId === c._id).map(toCard) };
    });
    const orphans = dishes.filter((d) => !known[d.categoryId]);
    if (orphans.length) sections.push({ _id: UNCATEGORIZED, name: "未分类", dishes: orphans.map(toCard) });

    this.sectionsMap = {};
    this.sectionOrder = sections.map((s) => {
      this.sectionsMap[s._id] = s;
      return s._id;
    });

    const activeId = this.sectionsMap[this.data.activeId] ? this.data.activeId : this.sectionOrder[0];
    this.setData({
      status: "ready",
      categories: sections.map((s) => ({ _id: s._id, name: s.name })),
      activeId,
      activeSection: this.sectionsMap[activeId],
    });
    this.applyBasket(planService.getBasket());
    if (this.data.keyword.trim()) this.onSearchInput({ detail: { value: this.data.keyword } });
  },

  onRetry() {
    this.setData({ status: "loading" });
    dishService.refresh().then(
      () => this.loadData(),
      (err) => this.setData({ status: "error", errorText: ui.errorText(err) })
    );
  },

  onOpenBooks() {
    this.setData({ showBooks: true });
  },

  onCloseBooks() {
    this.setData({ showBooks: false });
  },

  onBookSwitched() {
    this.setData({ status: "loading", keyword: "", searchOpen: false, searching: false, searchResults: [], broken: {} });
    planService.updateBadge();
    return this.reload();
  },

  onImportSamples() {
    return this.runSetup("正在放入示例菜", () => dishService.importSamples());
  },

  onStartEmpty() {
    return this.runSetup("正在准备", () => categoryService.ensureCategories(categoryService.DEFAULT_NAMES));
  },

  async runSetup(title, task) {
    if (this.busy) return;
    this.busy = true;
    wx.showLoading({ title, mask: true });
    try {
      await task();
      wx.hideLoading();
      await this.loadData();
    } catch (err) {
      wx.hideLoading();
      ui.alert("操作未完成", ui.errorText(err));
    }
    this.busy = false;
  },

  onTapCategory(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || id === this.data.activeId || !this.sectionsMap || !this.sectionsMap[id]) return;
    const prevIdx = (this.sectionOrder || []).indexOf(this.data.activeId);
    const nextIdx = (this.sectionOrder || []).indexOf(id);
    const dir = nextIdx >= prevIdx ? "next" : "prev";
    this.flipSeq = this.flipSeq === 1 ? 2 : 1;
    const nextScrollTop = this.data.scrollTop === 0 ? 0.1 : 0;
    this.setData({
      activeId: id,
      activeSection: this.sectionsMap[id],
      flipAnim: `flip-${dir}-${this.flipSeq}`,
      scrollTop: nextScrollTop,
    });
  },

  onOpenSearch() {
    this.setData({ searchOpen: true });
  },

  onCloseSearch() {
    this.setData({ searchOpen: false, keyword: "", searching: false, searchResults: [] });
  },

  onSearchInput(e) {
    const keyword = e.detail.value;
    const kw = keyword.trim();
    this.setData({
      keyword,
      searching: !!kw,
      searchResults: kw ? (this.allDishes || []).filter((d) => matchKeyword(d, kw)).map(toCard) : [],
    });
  },

  onClearSearch() {
    this.setData({ keyword: "", searching: false, searchResults: [] });
  },

  onPlus(e) {
    const id = e.currentTarget.dataset.id;
    if (this.data.basket[id] > 0) return;
    this.launchFlyCard(id);
    this.applyBasket(planService.add(id));
  },

  onMinus(e) {
    const id = e.currentTarget.dataset.id;
    let basket = this.data.basket;
    while (basket[id] > 0) {
      basket = planService.remove(id);
    }
    this.applyBasket(basket);
  },

  launchFlyCard(id) {
    const dish = (this.allDishes || []).find((d) => d._id === id);
    if (!dish) return;
    const scope = this.data.searching ? ".search-list" : ".body";
    const query = this.createSelectorQuery();
    query.select(`${scope} #dish-card-${id}`).boundingClientRect();
    query.select("#fab-confirm").boundingClientRect();
    query.exec(([cardRect, fabRect]) => {
      if (!cardRect) return;
      const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const targetX = fabRect ? fabRect.left + fabRect.width / 2 : win.windowWidth - 78;
      const targetY = fabRect ? fabRect.top + fabRect.height / 2 : win.windowHeight - 40;
      const cx = cardRect.left + cardRect.width / 2;
      const cy = cardRect.top + cardRect.height / 2;
      const key = `fly-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const flyer = {
        key,
        name: dish.name,
        cover: dish.coverThumb || dish.cover || "",
        initial: dish.name.slice(0, 1),
        x: cardRect.left,
        y: cardRect.top,
        w: cardRect.width,
        h: cardRect.height,
        dx: Math.round(targetX - cx),
        dy: Math.round(targetY - cy),
        go: false,
      };
      this.setData({ flyers: this.data.flyers.concat(flyer) }, () => {
        setTimeout(() => {
          const next = this.data.flyers.map((f) => (f.key === key ? Object.assign({}, f, { go: true }) : f));
          this.setData({ flyers: next });
        }, 20);
        setTimeout(() => {
          this.setData({ flyers: this.data.flyers.filter((f) => f.key !== key) });
        }, 480);
      });
    });
  },

  cartItemsOf(basket) {
    return (this.allDishes || [])
      .filter((d) => basket[d._id])
      .map((d) => ({
        _id: d._id,
        name: d.name,
        cover: d.coverThumb || d.cover,
        initial: d.name.slice(0, 1),
        qty: basket[d._id],
        added: false,
      }));
  },

  onOpenCart() {
    if (!this.data.basketCount) {
      ui.toast("尚未点菜");
      return;
    }
    this.setData({ showCart: true, cartItems: this.cartItemsOf(this.data.basket) });
  },

  onCloseCart() {
    closeSheet(this, "cartClosing", () => this.setData({ showCart: false }));
  },

  noop() {},

  onCartPlus(e) {
    this.applyBasket(planService.add(e.currentTarget.dataset.id));
  },

  onCartMinus(e) {
    this.applyBasket(planService.remove(e.currentTarget.dataset.id));
  },

  async onClearCart() {
    const plan = planService.getPlan();
    const bookId = bookService.currentId();
    const ok = await ui.confirm({
      title: "清空已选菜品？",
      content: "清空后需重新挑选。",
      confirmText: "清空",
      danger: true,
    });
    if (!ok) return;
    try {
      this.applyBasket(await planService.clear(plan, bookId));
    } catch (err) {
      await planService.sync().catch(() => {});
      this.applyBasket(planService.getBasket());
      await ui.alert("未能清空", ui.errorText(err));
    }
  },

  applyBasket(basket) {
    const basketByCat = {};
    (this.allDishes || []).forEach((d) => {
      if (basket[d._id]) {
        basketByCat[d.categoryId] = (basketByCat[d.categoryId] || 0) + basket[d._id];
      }
    });
    const basketCount = planService.getCount(basket);
    this.setData({
      basket,
      basketCount,
      basketByCat,
      ordered: false,
      orderedItems: {},
    });
    planService.syncTabBar(this, 0);
    if (this.data.showCart) {
      if (basketCount) this.setData({ cartItems: this.cartItemsOf(basket) });
      else this.onCloseCart();
    }
  },

  onGoToday() {
    if (!this.data.basketCount) return;
    this.setData({ showCart: false });
    wx.navigateTo({ url: "/pages/checkout/index" });
  },

  onOpenDish(e) {
    wx.navigateTo({ url: `/pages/dish-detail/index?id=${e.currentTarget.dataset.id}` });
  },

  onCoverError(e) {
    this.setData({ broken: Object.assign({}, this.data.broken, { [e.currentTarget.dataset.src]: true }) });
    ui.photoHint();
  },

  onWishFromSearch() {
    wx.navigateTo({ url: `/pages/wish-edit/index?name=${encodeURIComponent(this.data.keyword.trim())}` });
  },

  onDiagnose() {
    return diagnose.run();
  },

  onShareAppMessage() {
    return { title: bookService.isShared() ? "鸿鸿小私厨：家庭膳谱" : "鸿鸿小私厨", path: `/pages/menu/index?book=${bookService.currentId()}` };
  },

  onAddDish(e) {
    const id = (e && e.currentTarget.dataset.id) || this.data.activeId;
    const query = id && id !== UNCATEGORIZED ? `?categoryId=${id}` : "";
    wx.navigateTo({ url: `/pages/dish-edit/index${query}` });
  },
});
