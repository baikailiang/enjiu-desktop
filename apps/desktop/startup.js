// 首帧绘制前套用上次选择的主题，避免深色模式下出现白色启动屏；
// 同时同步系统绘制的窗口按钮颜色，标题栏不会和启动屏割裂。
const darkTheme = (() => {
  try { return localStorage.getItem("steplume-theme") === "dark"; } catch { return false; }
})();
if (darkTheme) document.documentElement.dataset.theme = "dark";
void Promise.resolve(window.desk?.setWindowTheme?.(darkTheme ? "dark" : "light")).catch(() => {});

// Let the startup status paint before loading the desktop UI module.
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    void import("./app.js").catch((error) => {
      console.error("加载工作台界面失败", error);
      const status = document.getElementById("startup-status");
      if (status) status.textContent = "工作台界面加载失败，请重新打开应用。";
    });
  });
});
