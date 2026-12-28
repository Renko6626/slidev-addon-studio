---
theme: default
title: Studio 公式框
layout: none
addons:
  - .
---

<div data-studio-element="text" v-drag="[64,44,840,NaN]" style="font-size:36px;font-weight:600">从函数到导数</div>

<div data-studio-element="text" v-drag="[64,120,360,NaN]" style="font-size:21px">导数的定义</div>

<StudioFormula v-drag="[64,188,385,NaN]" :font-size="24" latex="f'(x)=\lim_{h\to 0}\frac{f(x+h)-f(x)}{h}" />

<div data-studio-element="text" v-drag="[490,120,390,NaN]" style="font-size:21px">当函数为平方函数时</div>

<StudioFormula v-drag="[480,168,440,NaN]" :font-size="23" color="#2563eb" latex="\begin{aligned}f'(x)&amp;=\lim_{h\to0}\frac{(x+h)^2-x^2}{h}\\&amp;=\lim_{h\to0}(2x+h)\\&amp;=2x\end{aligned}" />

<div data-studio-element="text" v-drag="[64,440,840,NaN]" style="font-size:18px">双击编辑公式。拖动四角调整字号，拖动左右边缘改变框宽。</div>

---
title: 转换已有公式
---

# 转换已有公式

正文里的 $x^2$ 保持行内排版。下面的推导包含 Slidev 逐行高亮，保留原生格式。

$$ {1|2}
\begin{aligned}
F(x)&=\frac{x^3}{3} \\
F(1)-F(0)&=\frac{1}{3}
\end{aligned}
$$

单击下方的独立公式，在属性面板选择“转换为公式框”，再拖动或双击编辑。

$$
\int_0^1 x^2\,dx=\frac{1}{3}
$$
