# Prompt parsing heuristics (natural language)

Goal: extract a clean Zit prompt from typical Chinese requests.

## Trigger phrases

If a message contains any of these (case-insensitive), treat it as a text-to-image request:

- 文生图
- 生成图片 / 生成一张 / 生成几张
- 画图 / 画一张 / 帮我画
- 来一张 / 来几张

## Extract prompt text

Common patterns:

- `帮我画：<prompt>`
- `画一张<prompt>`
- `生成一张图片：<prompt>`
- `文生图：<prompt>`

Heuristics:

- If there is a colon-like separator (`:` `：` `，` `,` `\n`) after the trigger phrase, use the tail as prompt.
- Otherwise, remove the trigger phrase itself and use the remainder.

## Extract batch size

If user says:

- `来 N 张` / `生成 N 张` / `要 N 张`

Map N to `batchSize` and clamp to 1..6.

Handle Chinese numerals for 1..6:

- 一=1 二=2 两=2 三=3 四=4 五=5 六=6

Default `batchSize=1`.
