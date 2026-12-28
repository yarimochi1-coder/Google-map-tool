# ログインの仕組みと公開手順

## 仕組み
- 端末ごとの長いランダムな鍵で通す。サーバーには鍵そのものではなく照合用の値だけを、スプレッドシートの `devices` シートに置く。
- 合言葉を保存している端末は、受付中にアプリを開くだけで端末の鍵に切り替わる。未送信のデータはそのまま送られる。
- 新しい端末・新しい人・データが消えた端末は Google ログイン（`ADMIN_EMAILS` / `STAFF_EMAILS` に書いた人だけ）。
- 削除と一括取り込み（日次データ・レイヤー）は管理者だけ。サーバーで確認する。ピンの CSV/KML 取り込みは1件ずつの登録なので、画面で隠すだけ。
- 合言葉から切り替えた端末は管理者になる。

## 公開の順番
1. `clasp login` し直して `clasp clone` し、本番の Apps Script がマージ前の main の `gas/` と同じか確かめる（違えば先に取り込む）。
2. Google Cloud で OAuth クライアント ID（ウェブ）を作る。承認済みの JavaScript 生成元は `https://yarimochi1-coder.github.io`。
3. Apps Script の「プロジェクトの設定 → スクリプト プロパティ」に `GOOGLE_CLIENT_ID`、`ADMIN_EMAILS`（カンマ区切り）、必要なら `STAFF_EMAILS` を足す。
4. `clasp push` → Apps Script の画面で `authorizeLogin` を実行して許可する → **その後で**、今ある3つのデプロイを新しいバージョンに `clasp redeploy`（新しいデプロイは作らない）。許可の前に redeploy するとアプリが止まる恐れがある。
5. PR をマージする（GitHub 側の設定は要らない。クライアント ID はアプリが Apps Script から受け取る）。
6. `startMigration` を実行（72時間で自動で閉じる）。
7. 2人が、ふだんの開き方（ホーム画面のアイコンなど）で電波のある所で1回アプリを開く。開き直して更新後の版になれば切り替わる。
8. Mac で `python3 tools/migrate_tool_key.py <みのりペイントのフォルダ>`（配布エリアの台本の分）。
9. `checkMigration` のログで、2人の端末と台本だけか確かめる。知らない行があれば `devices` シートの `stopped` に何か書く。
10. 管理者が別のブラウザ（プライベートウィンドウ）で Google ログインを1回試す。iPhone のホーム画面版でも試す。
11. `finishMigration` を実行（条件がそろっていないと何も変えずに理由を出す）。

## ふだんの操作
- 端末を1台止める: `devices` シートのその行の `stopped` に何か書く。
- 人を止める: メールをプロパティから消し、その人の端末の行も `stopped` にする。
- 管理者・担当者を変える: 合言葉から切り替えた端末は `devices` シートの `role`（admin / staff）、Google の端末はプロパティのメール一覧。

## 戻し方
- `finishMigration` の前: アプリは PR を revert、サーバーは3つのデプロイを前のバージョンに `clasp redeploy`。端末は残っている合言葉を自動で使う。Mac の台本のファイルは合言葉に書き戻す。
- `finishMigration` の後: `reopenPasscode` を実行する。コードは戻さない（端末は合言葉をもう持っていないため）。
