import type { Schema } from "hast-util-sanitize";

const HTML_TAGS =
  "a abbr address article aside b bdi bdo blockquote br button caption center cite code col colgroup data dd del details dfn dialog div dl dt em fieldset figcaption figure font footer h1 h2 h3 h4 h5 h6 header hgroup hr i img input ins kbd label legend li main map area mark menu meter nav ol optgroup option output p picture pre progress q rp rt ruby s samp search section select small source span strike strong sub summary sup table tbody td textarea tfoot th thead time tr track tt u ul var video audio wbr".split(
    " ",
  );

const SVG_TAGS =
  "svg g defs symbol use path rect circle ellipse line polyline polygon text tspan textPath image clipPath mask pattern linearGradient radialGradient stop marker filter foreignObject switch title desc view feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence".split(
    " ",
  );

const MATH_TAGS =
  "math mi mn mo ms mtext mrow mfrac msqrt mroot mstyle msub msup msubsup munder mover munderover mmultiscripts mprescripts mtable mtr mtd mspace mpadded mphantom merror semantics annotation".split(
    " ",
  );

const EVERYWHERE =
  "className id style title lang dir role hidden align vAlign width height colSpan rowSpan scope headers span start reversed type value checked disabled selected multiple min max low high optimum step placeholder rows cols size open dateTime label name htmlFor border cellPadding cellSpacing bgColor color face noWrap alt shape coords controls loop muted playsInline preload poster kind srcLang tabIndex translate display encoding open".split(
    " ",
  );

const ARIA =
  "ActiveDescendant Atomic AutoComplete Busy Checked ColCount ColIndex ColSpan Controls Current DescribedBy Details Disabled ErrorMessage Expanded FlowTo HasPopup Hidden Invalid KeyShortcuts Label LabelledBy Level Live Modal MultiLine MultiSelectable Orientation Owns Placeholder PosInSet Pressed ReadOnly Relevant Required RoleDescription RowCount RowIndex RowSpan Selected SetSize Sort ValueMax ValueMin ValueNow ValueText"
    .split(" ")
    .map((name) => `aria${name}`);

const MATH_ATTRIBUTES =
  "mathvariant mathsize mathcolor mathbackground accent accentunder stretchy symmetric largeop movablelimits fence separator form lspace rspace minsize maxsize linethickness scriptlevel displaystyle columnalign rowalign columnspacing rowspacing columnlines rowlines columnspan rowspan frame framespacing depth voffset notation denomalign numalign bevelled".split(
    " ",
  );

const SVG_ATTRIBUTES =
  "xmlns xmlnsXLink version viewBox preserveAspectRatio x y x1 y1 x2 y2 cx cy r rx ry fx fy fr d points pathLength transform transformOrigin fill fillOpacity fillRule stroke strokeWidth strokeOpacity strokeLineCap strokeLineJoin strokeMiterLimit strokeDashArray strokeDashOffset opacity color colorInterpolation colorInterpolationFilters visibility overflow clip clipPath clipRule clipPathUnits mask maskUnits maskContentUnits maskType filter filterUnits primitiveUnits gradientUnits gradientTransform spreadMethod offset stopColor stopOpacity patternUnits patternContentUnits patternTransform markerStart markerMid markerEnd markerUnits markerWidth markerHeight refX refY orient fontFamily fontSize fontSizeAdjust fontStretch fontStyle fontVariant fontWeight textAnchor textDecoration textLength textRendering lengthAdjust letterSpacing wordSpacing writingMode dominantBaseline alignmentBaseline baselineShift dx dy rotate startOffset method spacing side vectorEffect shapeRendering imageRendering paintOrder pointerEvents floodColor floodOpacity lightingColor in in2 result mode operator k1 k2 k3 k4 stdDeviation edgeMode kernelMatrix kernelUnitLength order divisor bias targetX targetY preserveAlpha surfaceScale diffuseConstant specularConstant specularExponent limitingConeAngle pointsAtX pointsAtY pointsAtZ azimuth elevation z scale xChannelSelector yChannelSelector baseFrequency numOctaves seed stitchTiles radius amplitude exponent intercept slope tableValues values requiredFeatures systemLanguage xmlSpace xmlLang".split(
    " ",
  );

export const STATIC_TAGS: ReadonlySet<string> = new Set([
  ...HTML_TAGS,
  ...SVG_TAGS,
  ...MATH_TAGS,
]);

/* UNIT_BOUNDARY_DESCRIPTION: what a static page may hold: elements that show something by themselves, and attributes that neither run code nor name an address. An address stays only on a link, which the cleaner has already sent to the platform's question, and as bytes the page carries on a picture, a sound or a video. */
export const STATIC_SCHEMA: Schema = {
  tagNames: [...STATIC_TAGS],
  attributes: {
    "*": [
      ...EVERYWHERE,
      ...SVG_ATTRIBUTES,
      ...ARIA,
      ...MATH_ATTRIBUTES,
      "data*",
    ],
    a: ["href", "xLinkHref", "target", "rel"],
    area: ["href", "target", "rel"],
    img: ["src", "srcSet", "sizes"],
    source: ["src", "srcSet", "sizes", "media"],
    video: ["src"],
    audio: ["src"],
    track: ["src"],
    image: ["href", "xLinkHref"],
    feImage: ["href", "xLinkHref"],
    use: ["href", "xLinkHref"],
    linearGradient: ["href", "xLinkHref"],
    radialGradient: ["href", "xLinkHref"],
    pattern: ["href", "xLinkHref"],
    textPath: ["href", "xLinkHref"],
    filter: ["href", "xLinkHref"],
  },
  clobber: [],
  clobberPrefix: "",
  protocols: {},
  required: {},
  ancestors: {},
  strip: [],
};
