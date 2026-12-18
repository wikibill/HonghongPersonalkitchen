const dishService = require("../../services/dish");
const bookService = require("../../services/book");
const planService = require("../../services/plan");
const pantryService = require("../../services/pantry");
const ui = require("../../utils/ui");
const fileUtil = require("../../utils/file");
const { buildShoppingList } = require("../../utils/shopping");

Page({
  data: {
    hasContent: false,
    shopping: null,
    remainingCount: 0,
    buyUnboughtCount: 0,
    onlyUnbought: false,
    showStocked: false,
    selectedMap: {},
    selectedCount: 0,
    canMarkStock: false,
    canRemoveExtra: false,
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
    const remainingCount = Math.max(0, shopping.total - shopping.done);
    const buyUnboughtCount = shopping.buy.filter((i) => !i.checked).length;

    // 清理已经不存在或已买齐的选中项
    const validKeys = new Set(
      shopping.buy.concat(shopping.unknown, shopping.extras).filter((i) => !i.checked).map((i) => i.key)
    );
    const nextSelected = {};
    Object.keys(this.data.selectedMap).forEach((k) => {
      if (validKeys.has(k)) nextSelected[k] = this.data.selectedMap[k];
    });

    this.setData(
      Object.assign(
        { hasContent, shopping, remainingCount, buyUnboughtCount },
        this.selectionState(nextSelected)
      )
    );
    planService.syncTabBar(this, 2);
  },

  selectionState(map) {
    const entries = Object.values(map);
    const selectedCount = entries.length;
    const canMarkStock = entries.some((e) => e.group === "buy" || e.group === "unknown");
    const canRemoveExtra = entries.length > 0 && entries.every((e) => e.group === "extras");
    return { selectedMap: map, selectedCount, canMarkStock, canRemoveExtra };
  },

  // 点未买条目的选框：勾选进底部操作条，由底部选择「已买 / 家里有 / 删除」
  // 点已买条目的选框：直接撤销已买状态回到待买
  onTapRow(e) {
    const { key, name, group, checked } = e.currentTarget.dataset;
    if (checked) {
      planService.toggleChecked(key, null);
      return this.refresh();
    }
    const next = Object.assign({}, this.data.selectedMap);
    if (next[key]) delete next[key];
    else next[key] = { key, name, group };
    this.setData(this.selectionState(next));
  },

  onClearSelect() {
    this.setData(this.selectionState({}));
  },

  onBatchBought() {
    const { shopping, selectedMap } = this.data;
    if (!shopping) return;
    const all = shopping.buy.concat(shopping.unknown, shopping.extras);
    Object.keys(selectedMap).forEach((key) => {
      const row = all.find((r) => r.key === key);
      if (row && !row.checked) planService.toggleChecked(key, row.checkValue);
    });
    this.setData(this.selectionState({}));
    return this.refresh();
  },

  onBatchStock() {
    const names = Object.values(this.data.selectedMap)
      .filter((e) => e.group === "buy" || e.group === "unknown")
      .map((e) => e.name);
    if (!names.length) return;
    pantryService.add(names);
    this.setData(this.selectionState({}));
    ui.toast(`已记入常备 ${names.length} 样`);
    return this.refresh();
  },

  onBatchRemove() {
    const keys = Object.values(this.data.selectedMap)
      .filter((e) => e.group === "extras")
      .map((e) => e.key);
    keys.forEach((key) => planService.removeExtra(key));
    this.setData(this.selectionState({}));
    return this.refresh();
  },

  onToggleUnbought() {
    this.setData({ onlyUnbought: !this.data.onlyUnbought });
  },

  onHaveAll() {
    const names = (this.data.shopping.unknown || []).map((i) => i.name);
    if (!names.length) return;
    const n = pantryService.add(names);
    ui.toast(`已将 ${n} 样调料归入常备`);
    return this.refresh();
  },

  onToggleStocked() {
    this.setData({ showStocked: !this.data.showStocked });
  },

  onTapStocked(e) {
    const { key, name } = e.currentTarget.dataset;
    wx.showActionSheet({
      itemList: [`这次也要买「${name}」`, `标为已用完`],
      success: ({ tapIndex }) => {
        if (tapIndex === 0) {
          planService.toggleShoppingOverride(key);
          this.refresh();
        } else if (tapIndex === 1) {
          pantryService.setInStock(key, false);
          this.refresh();
        }
      },
      fail() {},
    });
  },

  onOpenPantry() {
    wx.navigateTo({ url: "/pages/pantry/index" });
  },

  async onAddExtra() {
    const name = await ui.prompt({ title: "另购一项", placeholder: "例如：水果、牛奶、纸巾" });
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
      ["待买", shopping.buy.filter((i) => !i.checked)],
      ["调料", shopping.unknown.filter((i) => !i.checked)],
      ["另购", shopping.extras.filter((i) => !i.checked)],
    ].filter(([, list]) => list.length);
    if (!groups.length) {
      ui.toast("已全部备齐");
      return;
    }
    const dishNames = (this.plannedDishes || []).map((d) => d.name).join("、");
    const head = dishNames ? `采买单（${dishNames}）` : "采买单";
    const body = groups.map(([title, list]) => `${title}：\n` + list.map(line).join("\n")).join("\n\n");
    fileUtil.copyText(`${head}\n${body}`);
  },

  onGoMenu() {
    wx.switchTab({ url: "/pages/menu/index" });
  },
});
