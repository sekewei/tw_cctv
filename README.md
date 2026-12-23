# 台灣即時攝影機

22 縣市即時攝影機：風景鏡頭是地方政府／國家風景區官方 YouTube 直播，
交通鏡頭是交通部公路局開放資料。清單數量與日期以 `index.html` 頁尾為準。

## 部署到 GitHub Pages（CI/CD）

1. 把本資料夾的**內容**推到 GitHub repo 的 `main` 分支
   （`index.html`、`data/`、`scripts/`、`.github/` 都在根目錄，不要多包一層資料夾）。
2. Repo → Settings → Pages → Build and deployment → Source 選 **GitHub Actions**。
3. 網址：`https://<帳號>.github.io/<repo>/`

## 自動更新

`.github/workflows/deploy.yml` 三種情況會跑：

- push 到 `main`：直接部署。
- 每天台北時間早上 8 點（排程）：先跑 `scripts/update-cameras.mjs`
  抓公路局最新清單、檢查精選直播還能不能嵌入，更新 `index.html`、
  commit 回 `main`，再部署。
- 手動：repo 的 Actions 頁按 Run workflow，馬上更新加部署。

注意：

- 排程只在預設分支（`main`）上跑；repo 若是 fork，排程預設停用，要在 Actions 頁啟用。
- 公開 repo 若 60 天沒有活動，GitHub 會停用排程，到 Actions 頁重新啟用即可。
- 精選鏡頭清單在 `data/scenic.json`。要新增景點，把一筆加進去
  （id、name、county、place、sourceOrg、youtubeId、category），
  下次更新就會檢查並收錄；停止直播或禁止嵌入的會自動暫時拿掉，恢復後自動回來。
- 公路局資料抓不到或數量異常時，更新會失敗並保留舊清單，網站照常是上一版。

放在 https 網站上時，YouTube 精選鏡頭會送出 Referer，可直接在頁面內播放。

網站：https://sekewei.github.io/tw_cctv/
