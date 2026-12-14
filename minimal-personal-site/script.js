/* 个人主页 · 交互脚本（无第三方依赖） */
(function () {
  "use strict";

  /* 1. 页脚年份自动更新 */
  var yearEl = document.querySelector("[data-year]");
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  /* 2. 复制邮箱：成功后按钮短暂变文案，失败则退化为选中文本框 */
  var copyBtn = document.querySelector("[data-copy]");
  if (copyBtn) {
    var label = copyBtn.querySelector("[data-copy-label]");
    var original = label ? label.textContent : "";
    var timer = null;

    copyBtn.addEventListener("click", function () {
      var text = copyBtn.getAttribute("data-copy") || "";

      var done = function () {
        if (!label) return;
        label.textContent = "已复制 ✓";
        copyBtn.classList.add("is-done");
        clearTimeout(timer);
        timer = setTimeout(function () {
          label.textContent = original;
          copyBtn.classList.remove("is-done");
        }, 1800);
      };

      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(text).then(done, fallback);
      } else {
        fallback();
      }

      function fallback() {
        var input = document.createElement("textarea");
        input.value = text;
        input.setAttribute("readonly", "");
        input.style.position = "fixed";
        input.style.opacity = "0";
        document.body.appendChild(input);
        input.select();
        try {
          if (document.execCommand("copy")) done();
          else if (label) label.textContent = text;
        } catch (err) {
          if (label) label.textContent = text; // 兜底：直接把地址显示出来
        }
        document.body.removeChild(input);
      }
    });
  }

  /* 3. 以后再往下加板块时，给新元素加上 .reveal-on-scroll 即可自动淡入 */
  var scrollTargets = document.querySelectorAll(".reveal-on-scroll");
  if (scrollTargets.length && "IntersectionObserver" in window) {
    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12 }
    );
    scrollTargets.forEach(function (el) { io.observe(el); });
  }
})();
