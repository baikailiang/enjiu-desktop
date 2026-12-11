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
