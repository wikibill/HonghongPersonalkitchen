const dishService = require("../../services/dish");
const bookService = require("../../services/book");
const planService = require("../../services/plan");
const pantryService = require("../../services/pantry");
const ui = require("../../utils/ui");
const fileUtil = require("../../utils/file");
const { buildShoppingList } = require("../../utils/shopping");

const SINK_MS = 450;

Page({
  data: {
    hasContent: false,
    dishesSummary: "",
    shopping: null,
    onlyUnbought: false,
    showStocked: false,
  },

  onShow() {
    planService.syncTabBar(this, 2);
    bookService.updateDot();
    this.refresh();
    dishService.refreshIfStale().then((changed) => {
      if (changed) this.refresh();
    });
  },

  async onPullDownRefresh() {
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
    const orderItems = planService.getAllOrderItems(plan);
    const hasOrders = Object.keys(orderItems).length > 0;
    const sourceItems = hasOrders ? orderItems : plan.items;
    const planned = dishes.filter((d) => sourceItems[d._id]).map((dish) => ({ dish, qty: sourceItems[dish._id] }));
    const shopping = buildShoppingList(planned, plan.checked, plan.extras, pantryService.getItems(), plan.shoppingOverrides);
    planService.rememberCheckedAmounts(shopping.buy.concat(shopping.unknown, shopping.stocked));
    this.plannedDishes = planned.map((p) => p.dish);
    const hasContent = planned.length > 0 || shopping.extras.length > 0;
    const orderCount = (plan.orders || []).length;
    const dishesSummary = planned.length
      ? `${orderCount > 1 ? `汇总 ${orderCount} 份点笺：` : "本次点菜："}${planned.map((p) => p.dish.name).join("、")}`
      : "";
    this.setData({ hasContent, dishesSummary, shopping });
    planService.syncTabBar(this, 2);
  },

  onToggleItem(e) {
    const key = e.currentTarget.dataset.key;
    const { buy, unknown, extras } = this.data.shopping;
    const item = buy.concat(unknown, extras).find((row) => row.key === key);
    if (!item) return;
    planService.toggleChecked(key, item.checked ? null : item.checkValue);
    this.markRow(key);
    clearTimeout(this.sinkTimer);
    return new Promise((resolve) => {
      this.sinkTimer = setTimeout(() => resolve(this.refresh()), SINK_MS);
    });
  },

  markRow(key) {
    const shopping = this.data.shopping;
    const patch = {};
    ["buy", "unknown", "extras"].forEach((group) => {
      shopping[group].forEach((item, i) => {
        if (item.key !== key) return;
        patch[`shopping.${group}[${i}].checked`] = !item.checked;
        patch[`shopping.${group}[${i}].pop`] = !item.checked;
        patch[`shopping.${group}[${i}].boughtText`] = item.checked ? "" : item.amountText;
        patch[`shopping.${group}[${i}].remainingText`] = item.checked ? item.amountText : "";
        if (group === "buy" || group === "unknown") {
          patch[`shopping.hasUnbought.${group}`] = item.checked || shopping[group].some((row) => row.key !== key && !row.checked);
        }
        patch["shopping.done"] = shopping.done + (item.checked ? -1 : 1);
      });
    });
    this.setData(patch);
  },

  onToggleUnbought() {
    this.setData({ onlyUnbought: !this.data.onlyUnbought });
  },

  onBuyAnyway(e) {
    planService.toggleShoppingOverride(e.currentTarget.dataset.key);
    return this.refresh();
  },

  onHaveIt(e) {
    pantryService.add(e.currentTarget.dataset.name);
    return this.refresh();
  },

  onHaveAll() {
    const names = this.data.shopping.unknown.map((i) => i.name);
    const n = pantryService.add(names);
    ui.toast(`${n} 样加进库存了`);
    return this.refresh();
  },

  onRanOut(e) {
    pantryService.setInStock(e.currentTarget.dataset.key, false);
    return this.refresh();
  },

  onToggleStocked() {
    this.setData({ showStocked: !this.data.showStocked });
  },

  onOpenPantry() {
    wx.navigateTo({ url: "/pages/pantry/index" });
  },

  async onAddExtra() {
    const name = await ui.prompt({ title: "还要买什么", placeholder: "比如：牛奶、纸巾" });
    if (!name) return;
    if (name.length > 20) {
      ui.toast("最多 20 个字");
      return;
    }
    planService.addExtra(name);
    return this.refresh();
  },

  onCopyList() {
    const { shopping } = this.data;
    if (!shopping) return;
    const line = (i) => `· ${i.name}${i.remainingText ? " " + i.remainingText : ""}`;
    const groups = [
      ["", shopping.buy.filter((i) => !i.checked)],
      ["调料（家里有没有看一眼）", shopping.unknown.filter((i) => !i.checked)],
      ["另外要买", shopping.extras.filter((i) => !i.checked)],
    ].filter(([, list]) => list.length);
    if (!groups.length) {
      ui.toast("都买齐了");
      return;
    }
    const dishNames = (this.plannedDishes || []).map((d) => d.name).join("、");
    const head = dishNames ? `买菜清单（${dishNames}）` : "买菜清单";
    const body = groups.map(([title, list]) => (title ? `${title}：\n` : "") + list.map(line).join("\n")).join("\n\n");
    fileUtil.copyText(`${head}\n${body}`);
  },

  onRemoveExtra(e) {
    planService.removeExtra(e.currentTarget.dataset.key);
    return this.refresh();
  },

  onGoMenu() {
    wx.switchTab({ url: "/pages/menu/index" });
  },
});
