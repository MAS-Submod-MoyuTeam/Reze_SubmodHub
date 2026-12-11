/**
 * 分段控件的选中态只有两条口径，别再各写一份。
 *
 * 与客户端 `segmentStyles.ts` 语义一致，共用两端的公共主题词汇
 * （`theme/themes/reze-dark.css`）。以前是「白底叠浅灰底 + shadow-xs」，挪到深色后
 * 同类问题是「深灰叠深灰」，选中项都分不清。现在统一成：
 * - 选一个值（来源、平台、语言、分发方式、上传形态）→ 选中项实心主色；
 * - 切一个视图（Tab）→ 选中项比分段条(neutral-900)抬起一级(neutral-800)，
 *   靠 inset 描边 + 阴影分开，不抢主色（导航本来就不是主操作）。
 *
 * `...SegmentClass` 只拼「盒子 + 状态」，调用方按需传入自己的 padding 与字号。
 */

const VALUE_SELECTED = 'bg-emerald-600 text-white shadow-xs';
const VALUE_IDLE = 'text-neutral-300 hover:text-neutral-100 hover:bg-neutral-800';
const TAB_SELECTED = 'bg-neutral-800 text-neutral-100 shadow-sm ring-1 ring-inset ring-neutral-600';
const TAB_IDLE = 'text-neutral-300 hover:text-neutral-100 hover:bg-neutral-800/50';

/** 选值类分段项的选中态。 */
export const valueStateClass = (selected: boolean): string => (selected ? VALUE_SELECTED : VALUE_IDLE);

/** 视图切换 Tab 的选中态。 */
export const tabStateClass = (selected: boolean): string => (selected ? TAB_SELECTED : TAB_IDLE);

/** 选值类分段项：默认盒子就是表单里那种整行按钮。 */
export const valueSegmentClass = (
  selected: boolean,
  box = 'py-1.5 text-xs font-medium rounded',
): string => `${box} transition-colors ${valueStateClass(selected)}`;

/** 视图切换 Tab：默认盒子是工作台/审核台顶部那种胶囊按钮。 */
export const tabSegmentClass = (
  selected: boolean,
  box = 'px-3 py-1.5 rounded',
): string => `${box} transition-colors ${tabStateClass(selected)}`;
