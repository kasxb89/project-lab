# 极简个人主页

一张只放姓名、一句介绍和联系方式的静态名片。支持中英文姓名、邮件跳转、复制邮箱和自动更新页脚年份，无需安装依赖。

## 三步换成自己的主页

1. 在 [index.html](index.html) 中搜索「你的名字」和 `Your&nbsp;Name`，替换导航、标题、正文和页脚的示例名称。
2. 重写 `.hero__intro`，同步调整 `description`、`og:title` 和 `og:description`，让分享摘要和页面内容一致。
3. 全文替换 `hello@example.com`，包括 `mailto:`、`data-copy` 和页脚。只填写愿意公开的邮箱。

双击 `index.html` 即可预览。也可在当前目录运行 `python3 -m http.server 8000 --bind 127.0.0.1`，打开 [本地页面](http://127.0.0.1:8000/)。

## 调整与发布

[styles.css](styles.css) 顶部的 `:root` 定义配色。[script.js](script.js) 处理页脚年份、复制反馈及滚动入场效果。把这三个文件放在同一个静态站点目录即可发布。

上线前试一遍手机窄屏、键盘焦点、邮件链接和复制按钮。部分浏览器限制本地文件访问剪贴板，建议在 HTTPS 站点上再做一次复制检查。
