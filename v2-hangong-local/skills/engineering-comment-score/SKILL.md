---
name: engineering-comment-score
description: 按工程获客工作台的六类本地规则给抖音评论判分，核对字数、点赞、回复、时间、IP属地和专业词；用于检查入围门槛或排查评分差异，不执行采集、关注或私信。
---

# 工程评论本地判分

使用 `scripts/score.cjs`，直接加载工作台的 `comment-score.cjs`、专业词库和当前 SQLite 设置，不手写另一套分值。脚本只读，不调用 DeepSeek，也不操作抖音。

从截图或用户资料提取：评论正文、页面显示的 IP 属地、评论时间、评论获赞、评论回复。区分“未识别”和数值 0；不能把缺失指标猜成 0。相对时间按北京时间解析，截图无拍摄日期时说明以运行当日为基准。

在项目根目录运行，标准输入是 JSON：

```powershell
'{"comment":"示例项目需要复核消防工程量。","ip":"山东","commentTime":"1周前","likes":2,"replies":1}' | node .\skills\engineering-comment-score\scripts\score.cjs
```

若技能安装在 Codex 技能目录，从任意目录调用时传 `--project <工作台目录>`。输出包含六项分值、总分、当前门槛及是否达到本地分数门槛。得分只反映本地评分结果。还需核对视频和评论日期、主页属地、历史任务和运行开关。AI 分类仅供参考。
