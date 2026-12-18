// 下单成功页（点菜笺）：极具仪式感的新中式竖版菜单小票，支持一键绘制高清点菜笺长图保存/发给家人
const dishService = require("../../services/dish");
const bookService = require("../../services/book");
const planService = require("../../services/plan");
const ui = require("../../utils/ui");

const CN_NUM = ["零", "壹", "贰", "叁", "肆", "伍", "陆", "柒", "捌", "玖", "拾"];
const MEAL_MAP = { 早餐: "早膳", 午餐: "午膳", 晚餐: "晚膳", 夜宵: "宵夜" };

function toCnQty(n) {
  const num = Number(n) || 1;
  if (num >= 1 && num <= 10) return `${CN_NUM[num]}份`;
  return `× ${num}`;
}

function toCnDishBig(n) {
  const num = Number(n) || 0;
  if (num >= 1 && num <= 10) return `${CN_NUM[num]}道`;
  return `${num}道`;
}

function formatDotDate(str) {
  if (!str) {
    const d = new Date();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${d.getFullYear()}.${mm}.${dd}`;
  }
  return String(str).replace(/-/g, ".");
}

Page({
  data: {
    ready: false,
    saving: false,
    note: {
      kitchenName: "鸿鸿小私厨",
      metaLine: "",
      items: [],
      orderRemark: "",
      countBig: "",
      etaText: "洗完手就开饭",
    },
  },

  async onLoad(options = {}) {
    this.orderId = options.orderId || "";
    await this.loadNote();
  },

  async loadNote() {
    let dishes = [];
    try {
      dishes = await dishService.listDishes();
    } catch (err) {
      ui.toast(ui.errorText(err));
    }
    const order = planService.getOrder(this.orderId);
    const book = bookService.current();
    const orderItems = (order && order.items) || {};
    const planned = dishes.filter((d) => orderItems[d._id]).map((dish) => ({ dish, qty: orderItems[dish._id] }));

    if (!order || !planned.length) {
      wx.switchTab({ url: "/pages/today/index" });
      return;
    }

    planService.takeFreshOrder(order.id);

    const mealLabel = MEAL_MAP[order.meal] || order.meal || "晚膳";
    const seatOrWho = order.orderedBy ? `点菜：${order.orderedBy}` : "席位：家里餐桌";
    const metaLine = `${formatDotDate(order.date)} · ${mealLabel} · ${seatOrWho}`;

    const remarkParts = [];
    if (order.flavors && order.flavors.length) remarkParts.push(order.flavors.join(" / "));
    if (order.note) remarkParts.push(order.note);

    const items = planned.map(({ dish, qty }) => ({
      _id: dish._id,
      name: dish.name,
      qty,
      qtyText: toCnQty(qty),
      remark: "",
    }));

    const etaText = order.cook ? `${order.cook}掌勺 · 洗完手就开饭` : "洗完手就开饭";

    this.noteData = {
      kitchenName: book && book.family ? book.name : "鸿鸿小私厨",
      metaLine,
      items,
      orderRemark: remarkParts.join("；"),
      countBig: toCnDishBig(items.length),
      etaText,
    };

    this.setData({ ready: true, note: this.noteData });
  },

  async onSaveNote() {
    if (this.data.saving || !this.noteData) return;
    this.setData({ saving: true });
    wx.showLoading({ title: "正在绘笺", mask: true });
    try {
      const tempFilePath = await this.renderNoteCanvas(this.noteData);
      wx.hideLoading();
      this.setData({ saving: false });
      if (wx.showShareImageMenu) {
        wx.showShareImageMenu({ path: tempFilePath, fail: (err) => ui.apiFail("保存点菜笺", err) });
      } else {
        wx.previewImage({ urls: [tempFilePath] });
      }
    } catch (err) {
      wx.hideLoading();
      this.setData({ saving: false });
      if (err && /cancel/i.test(err.errMsg || "")) return;
      ui.alert("没存成点菜笺", ui.errorText(err));
    }
  },

  renderNoteCanvas(note) {
    return new Promise((resolve, reject) => {
      this.createSelectorQuery()
        .select("#note-canvas")
        .fields({ node: true })
        .exec((res) => {
          const canvas = res && res[0] && res[0].node;
          if (!canvas) {
            reject(new Error("画布未就绪，请稍后再试"));
            return;
          }
          const W = 375;
          const M = 24;
          const cardX = M;
          const cardW = W - M * 2;
          const innerPad = 5;
          const contentX = cardX + innerPad + 24;
          const contentRight = cardX + cardW - innerPad - 24;

          const ctx = canvas.getContext("2d");
          const dpr = Math.min(3, Math.max(2, (wx.getWindowInfo && wx.getWindowInfo().pixelRatio) || 2));

          const rowH = 34;
          const remarkH = note.orderRemark ? 38 : 0;
          const cardH = Math.max(520, 160 + note.items.length * rowH + remarkH + 220);
          const H = cardH + M * 2;

          canvas.width = W * dpr;
          canvas.height = H * dpr;
          ctx.scale(dpr, dpr);

          const SERIF = '"Songti SC", "STSong", "Noto Serif SC", Georgia, serif';
          const SANS = '"PingFang SC", -apple-system, sans-serif';

          // 1. 宣纸米白底色
          ctx.fillStyle = "#F7F4EE";
          ctx.fillRect(0, 0, W, H);

          // 2. 暖白点菜笺卡片 + 弥散阴影 + 双线边框
          ctx.save();
          ctx.shadowColor = "rgba(36, 33, 30, 0.08)";
          ctx.shadowBlur = 20;
          ctx.shadowOffsetY = 6;
          ctx.fillStyle = "#FCFBF8";
          ctx.fillRect(cardX, M, cardW, cardH);
          ctx.restore();

          ctx.strokeStyle = "#DCD5C7";
          ctx.lineWidth = 1;
          ctx.strokeRect(cardX + 0.5, M + 0.5, cardW - 1, cardH - 1);

          ctx.strokeStyle = "#EAE4D8";
          ctx.lineWidth = 0.8;
          ctx.strokeRect(cardX + innerPad + 0.5, M + innerPad + 0.5, cardW - innerPad * 2 - 1, cardH - innerPad * 2 - 1);

          // 3. 笺头
          let y = M + 52;
          ctx.fillStyle = "#24211E";
          ctx.font = `600 22px ${SERIF}`;
          ctx.textAlign = "center";
          ctx.fillText(note.kitchenName, W / 2, y);

          y += 22;
          ctx.fillStyle = "#8C857B";
          ctx.font = `400 12px ${SERIF}`;
          ctx.fillText("今 日 膳 单", W / 2, y);

          y += 24;
          ctx.font = `400 11px ${SANS}`;
          ctx.fillText(note.metaLine, W / 2, y);

          y += 24;
          ctx.save();
          ctx.strokeStyle = "#EAE4D8";
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(contentX, y);
          ctx.lineTo(contentRight, y);
          ctx.stroke();
          ctx.restore();

          // 4. 菜品清单
          y += 30;
          note.items.forEach((item) => {
            ctx.textAlign = "left";
            ctx.fillStyle = "#24211E";
            ctx.font = `500 15px ${SERIF}`;
            const nameW = ctx.measureText(item.name).width;
            ctx.fillText(item.name, contentX, y);

            ctx.textAlign = "right";
            ctx.fillStyle = "#8C857B";
            ctx.font = `400 13px ${SERIF}`;
            const qtyW = ctx.measureText(item.qtyText).width;
            ctx.fillText(item.qtyText, contentRight, y);

            const dotStart = contentX + nameW + 10;
            const dotEnd = contentRight - qtyW - 10;
            if (dotEnd > dotStart + 8) {
              ctx.save();
              ctx.strokeStyle = "#DDD6C8";
              ctx.setLineDash([1.5, 4]);
              ctx.beginPath();
              ctx.moveTo(dotStart, y - 4);
              ctx.lineTo(dotEnd, y - 4);
              ctx.stroke();
              ctx.restore();
            }
            y += rowH;
          });

          if (note.orderRemark) {
            y += 6;
            ctx.textAlign = "left";
            ctx.fillStyle = "#8C857B";
            ctx.font = `400 11px ${SANS}`;
            ctx.fillText(`口味备注：${note.orderRemark}`.slice(0, 26), contentX, y);
          }

          // 5. 笺尾置于卡片底部区域（保证修长呼吸感），全宋体排版
          const footLineY = M + cardH - 186;
          ctx.strokeStyle = "#EAE4D8";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(contentX, footLineY);
          ctx.lineTo(contentRight, footLineY);
          ctx.stroke();

          let fy = footLineY + 34;
          ctx.textAlign = "left";
          ctx.font = `400 13px ${SERIF}`;
          ctx.fillStyle = "#8C857B";
          ctx.fillText("菜品总计", contentX, fy);
          ctx.fillText("共计", contentX + 74, fy);
          ctx.fillStyle = "#24211E";
          ctx.font = `700 22px ${SERIF}`;
          ctx.fillText(note.countBig, contentX + 108, fy + 1);

          fy += 32;
          ctx.font = `400 13px ${SERIF}`;
          ctx.fillStyle = "#8C857B";
          ctx.fillText("合　　计", contentX, fy);
          ctx.fillStyle = "#24211E";
          ctx.font = `500 13px ${SERIF}`;
          ctx.fillText("爱意结算", contentX + 74, fy);

          fy += 30;
          ctx.font = `400 13px ${SERIF}`;
          ctx.fillStyle = "#8C857B";
          ctx.fillText("预计出餐", contentX, fy);
          ctx.fillStyle = "#24211E";
          ctx.font = `500 13px ${SERIF}`;
          ctx.fillText(note.etaText, contentX + 74, fy);

          fy += 38;
          ctx.fillStyle = "#8C857B";
          ctx.font = `400 13px ${SERIF}`;
          ctx.fillText("灶火已起，静候佳肴", contentX, fy);

          // 6. 右下角放大版朱砂红田字方印「大厨已接」
          ctx.save();
          const sealX = contentRight - 38;
          const sealY = M + cardH - 70;
          ctx.translate(sealX, sealY);
          ctx.rotate((-12 * Math.PI) / 180);
          ctx.globalAlpha = 0.85;
          const sz = 72;
          ctx.strokeStyle = "#A8382B";
          ctx.lineWidth = 2.4;
          ctx.strokeRect(-sz / 2, -sz / 2, sz, sz);
          ctx.lineWidth = 1;
          ctx.strokeRect(-sz / 2 + 4, -sz / 2 + 4, sz - 8, sz - 8);
          ctx.fillStyle = "#A8382B";
          ctx.font = `700 21px ${SERIF}`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("大", 14, -14);
          ctx.fillText("厨", 14, 14);
          ctx.fillText("已", -14, -14);
          ctx.fillText("接", -14, 14);
          ctx.restore();

          wx.canvasToTempFilePath({
            canvas,
            fileType: "png",
            quality: 1,
            success: (r) => resolve(r.tempFilePath),
            fail: reject,
          });
        });
    });
  },

  onBackMenu() {
    wx.switchTab({ url: "/pages/menu/index" });
  },

  onGoShopping() {
    wx.switchTab({ url: "/pages/shopping/index" });
  },

  onShareAppMessage() {
    const id = bookService.currentId();
    return {
      title: `${this.data.note.kitchenName} · 今日膳单已定，灶火已起`,
      path: `/pages/today/index${id ? `?book=${id}` : ""}`,
    };
  },
});
