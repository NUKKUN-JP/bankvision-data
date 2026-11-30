# bankvision-data

BANKVISION（Velo）の材料パックの置き場所。見る人のアプリは、ここ（data ブランチ）の材料を読み、データベース（Neon）には問い合わせない。

- `main` ブランチ：作る仕組み（`.github/workflows/pack.yml`・`scripts/`）
- `data` ブランチ：材料パック（`index.json`・`pack/<日>/<作った時刻>/<会場>.json`）。作るたびに1つの記録だけに置き換えるので、大きくならない

要る Secrets：`ADMIN_KEY`（Cloudflare の velo に登録したのと同じ合言葉）
