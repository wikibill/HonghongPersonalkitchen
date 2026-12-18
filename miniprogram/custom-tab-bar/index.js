Component({
  data: {
    selected: 0,
    orderedBadge: false,
    shoppingBadge: "",
    mineDot: false,
    list: [
      {
        pagePath: "/pages/menu/index",
        text: "膳谱",
        iconPath: "/images/tabbar/menu.png",
        selectedIconPath: "/images/tabbar/menu-active.png",
      },
      {
        pagePath: "/pages/today/index",
        text: "点笺",
        iconPath: "/images/tabbar/today.png",
        selectedIconPath: "/images/tabbar/today-active.png",
      },
      {
        pagePath: "/pages/shopping/index",
        text: "买菜",
        iconPath: "/images/tabbar/shopping.png",
        selectedIconPath: "/images/tabbar/shopping-active.png",
      },
      {
        pagePath: "/pages/logs/index",
        text: "食记",
        iconPath: "/images/tabbar/logs.png",
        selectedIconPath: "/images/tabbar/logs-active.png",
      },
      {
        pagePath: "/pages/mine/index",
        text: "私厨",
        iconPath: "/images/tabbar/mine.png",
        selectedIconPath: "/images/tabbar/mine-active.png",
      },
    ],
  },

  methods: {
    onSwitch(e) {
      const { path, index } = e.currentTarget.dataset;
      if (index === this.data.selected) return;
      wx.switchTab({ url: path });
    },
  },
});
