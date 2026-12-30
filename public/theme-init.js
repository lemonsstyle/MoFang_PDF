(function () {
  try {
    var saved = localStorage.getItem("mofang-theme");
    var theme = saved === "light" || saved === "dark" ? saved : null;
    if (!theme) {
      theme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    document.documentElement.dataset.theme = theme;
  } catch (e) {
    document.documentElement.dataset.theme = "light";
  }
})();
