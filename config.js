// 共有サイト設定。JSONの取得先はここで切り替える。
// 例: 公開リポジトリのGitHub Pagesに置く場合は
//   dataUrl: "https://<user>.github.io/<repo>/data/latest.json"
// URLパラメータ ?data=<URL> でも上書きできる。
window.SHARE_SITE_CONFIG = {
  dataUrl: "data/latest.json",
  refreshMinutes: 3,
};
