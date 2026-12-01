// 划线弹出菜单的选项：固定顺序，不再提供自定义（自定义用处不大，反而让菜单不稳定）
export type PopupOptionKey =
  | "note"
  | "highlight"
  | "translation"
  | "copy"
  | "dict"
  | "browser"
  | "speaker"
  | "speech-start"
  | "assistant"
  | "explain";

export interface PopupOptionItem {
  key: PopupOptionKey;
  name: string;
  title: string;
  icon: string;
  /** 次要功能：默认收在「更多」里 */
  secondary?: boolean;
}

export const popupList: PopupOptionItem[] = [
  {
    key: "note",
    name: "note",
    title: "Take a note",
    icon: "note",
  },
  {
    key: "highlight",
    name: "highlight",
    title: "Highlight",
    icon: "highlight",
  },
  {
    key: "translation",
    name: "translation",
    title: "Translate",
    icon: "translation",
  },
  {
    key: "copy",
    name: "copy",
    title: "Copy",
    icon: "copy",
  },
  {
    key: "dict",
    name: "dict",
    title: "Dictionary",
    icon: "dict",
    secondary: true,
  },
  {
    key: "browser",
    name: "browser",
    title: "Search on the Internet",
    icon: "browser",
    secondary: true,
  },
  {
    key: "speaker",
    name: "speaker",
    title: "Speak the text",
    icon: "speaker",
    secondary: true,
  },
  {
    key: "speech-start",
    name: "speech-start",
    title: "Read from here",
    icon: "earphone",
    secondary: true,
  },
  {
    key: "assistant",
    name: "assistant",
    title: "Ask AI",
    icon: "ai-assist",
  },
  {
    key: "explain",
    name: "explain",
    title: "I don't get it",
    icon: "explain",
  },
];

export const popupOptionMap = popupList.reduce(
  (result, item) => ({ ...result, [item.key]: item }),
  {} as Record<PopupOptionKey, PopupOptionItem>
);
