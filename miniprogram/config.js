// 云开发环境 ID 配置：优先读取本地未入库的 config.local.js，防止私密环境 ID 泄露到 Git 仓库
let localConfig = {};
try {
  localConfig = require("./config.local.js");
} catch (err) {}

module.exports = {
  ENV_ID: localConfig.ENV_ID || "",
};
