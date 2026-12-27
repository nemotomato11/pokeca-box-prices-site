// 共有サイト設定。JSONの取得先はここで切り替える。
// 価格JSONは公開リポジトリ pokeca-box-prices-site の data/latest.json を
// 30分ごとの定期処理が更新し、GitHub Pages経由で読む（CORS許可あり）。
// Cloudflare Pages（pokeca-boxprice.pages.dev）は直接アップロード形式のため、
// リポジトリ更新は自動反映されない。そのため取得先をこちらに向けている。
// URLパラメータ ?data=<URL> でも上書きできる。
window.SHARE_SITE_CONFIG = {
  dataUrl: "https://nemotomato11.github.io/pokeca-box-prices-site/data/latest.json",
  refreshMinutes: 3,
};
