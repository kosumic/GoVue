# App icon

`icon.png` is the 1024 × 1024 black GoVue mark with an alpha-transparent
background, based on the supplied artwork. The play triangle is black and
all enclosed negative space is transparent.

Both Native Shell release scripts package `icon.png`. The iOS bundle includes it
unchanged as `AppIcon.png`. Android's splash also uses the original image.

Android's launcher uses adaptive icon resources with a white background and the
same transparent artwork. An 18/108 foreground inset maps the original canvas to
the adaptive icon's visible viewport, preserving the iOS logo proportions without
the launcher's extra legacy-icon padding. Android 13+ also uses that foreground
for themed icons. Launcher sizing changes belong in these Android resources;
keep the shared artwork unchanged when iOS already looks correct.

The built-in imagegen tool edited the supplied artwork with this prompt:

> Use case: background-extraction. Edit target: supplied GoVue app icon.
> Make the entire red abstract human-shaped mark and its play triangle
> solid black (#000000). Remove the warm cream background completely,
> including every enclosed negative space, and replace it with real alpha
> transparency. Preserve the original artwork's exact silhouette, smooth
> antialiased edges, rounded line ends, internal play triangle, position,
> proportions, and 1024 by 1024 square canvas. Change only the color and
> background. No redesign, shadows, border, added objects, or checkerboard
> pixels.

The Tip Jar bundles the USDC, USDT, Base and Solana marks to identify each
wallet destination. The official artwork and its sources are documented in
[Whip’s brand asset credits](https://github.com/kosumic/whip/blob/main/assets/brand/README.md).
