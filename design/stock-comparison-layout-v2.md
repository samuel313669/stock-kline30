# 股票对比：涨跌幅排序效果图

状态：已按设计稿实现布局及两种涨跌幅排序。

实际页面：[桌面截图](stock-comparison-layout-implemented-desktop.png)、[手机截图](stock-comparison-layout-implemented-mobile.png)、[手机排序](stock-comparison-sort-implemented-mobile.png)、[所选股票信息](stock-comparison-info-implemented-mobile.png)。

![股票对比排序效果图](stock-comparison-layout-v2.png)

左侧筛选区下方增加最近 X 日和窗口涨跌幅两种排序，均支持升序、降序。X 按交易日计数，可自定义，效果图以 20 日为例。股票行右侧显示当前排序指标，覆盖明细增加最近 X 日涨幅、窗口涨幅两列。

排序覆盖左侧筛选后的全部股票，包含分页；保留所选股票、统一时间参考和全部股票同图对比。

最近 X 日以最近已收盘交易日为终点，按 X 个交易日的累计涨跌幅计算，与图表平移独立；窗口涨跌幅沿用股票对比的统一起点收盘价与窗口末点收盘价，随当前周期、日期窗口更新。实现保持统一起止时点和复权口径；缺行情、缺基准或因子不足显示缺失并置于排序末尾，不补零。

使用内置 imagegen 在 [上一版效果图](stock-comparison-layout-v1.png) 上编辑；完整提示词见 [生成提示词](stock-comparison-layout-v2-prompt.txt)。图中行情和排序值仅用于说明布局。
