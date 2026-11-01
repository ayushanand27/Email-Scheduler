import { useRef, type ReactNode } from "react";
import {
  AlignCenterIcon, AlignLeftIcon, BoldIcon, IndentIcon, ItalicIcon, LinkIcon, ListIcon, ListOrderedIcon,
  OutdentIcon, QuoteIcon, RedoIcon, StrikeIcon, UnderlineIcon, UndoIcon,
} from "./icons";

/** One toolbar button: the document.execCommand to run and its optional argument. */
type Tool = { title: string; cmd: string; arg?: string; icon: ReactNode };
const I = 18;

// Groups follow the toolbar in the Figma; a divider is drawn between groups.
const GROUPS: Tool[][] = [
  [
    { title: "Undo", cmd: "undo", icon: <UndoIcon size={I} /> },
    { title: "Redo", cmd: "redo", icon: <RedoIcon size={I} /> },
  ],
  [
    { title: "Bold", cmd: "bold", icon: <BoldIcon size={I} /> },
    { title: "Italic", cmd: "italic", icon: <ItalicIcon size={I} /> },
    { title: "Underline", cmd: "underline", icon: <UnderlineIcon size={I} /> },
  ],
  [
    { title: "Align center", cmd: "justifyCenter", icon: <AlignCenterIcon size={I} /> },
    { title: "Align left", cmd: "justifyLeft", icon: <AlignLeftIcon size={I} /> },
  ],
  [
    { title: "Numbered list", cmd: "insertOrderedList", icon: <ListOrderedIcon size={I} /> },
    { title: "Bullet list", cmd: "insertUnorderedList", icon: <ListIcon size={I} /> },
    { title: "Indent", cmd: "indent", icon: <IndentIcon size={I} /> },
    { title: "Outdent", cmd: "outdent", icon: <OutdentIcon size={I} /> },
    { title: "Quote", cmd: "formatBlock", arg: "blockquote", icon: <QuoteIcon size={I} /> },
  ],
  [{ title: "Strikethrough", cmd: "strikeThrough", icon: <StrikeIcon size={I} /> }],
];

const btn = "flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100";

/** Small rich-text editor on contentEditable. Emits HTML through onChange. */
/** Minimal rich-text editor (bold, lists, links...) that reports its HTML through onChange. */
export function RichEditor({ onChange }: { onChange: (html: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);

  const exec = (cmd: string, arg?: string) => {
    ref.current?.focus();
    document.execCommand(cmd, false, arg);
    onChange(ref.current?.innerHTML ?? "");
  };
  const link = () => {
    const url = window.prompt("Link URL (https://…)");
    if (url && /^https?:\/\//i.test(url)) exec("createLink", url);
  };
  const keep = (e: { preventDefault: () => void }) => e.preventDefault(); // don't steal the text selection

  return (
    <div
      role="presentation" /* click-to-focus is only a convenience; the real control is the textbox below */
      className="min-h-[520px] cursor-text rounded-2xl bg-[#fafafa] px-5 pb-6 pt-5"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault();
          ref.current?.focus();
        }
      }}
    >
      <div
        ref={ref}
        contentEditable
        role="textbox"
        aria-multiline="true"
        aria-label="Email body"
        data-placeholder="Type Your Reply..."
        onInput={() => onChange(ref.current?.innerHTML ?? "")}
        onPaste={(e) => {
          e.preventDefault();
          document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
        }}
        className="rich min-h-[44px] px-1 py-2 text-[16px] leading-relaxed outline-none"
      />

      <div className="mt-3 flex flex-wrap items-center gap-1 rounded-full bg-white px-3 py-1.5 shadow-sm ring-1 ring-slate-100" role="toolbar" aria-label="Formatting">
        {GROUPS.slice(0, 1).map((g) =>
          g.map((t) => (
            <button key={t.title} type="button" title={t.title} aria-label={t.title} onMouseDown={keep} onClick={() => exec(t.cmd, t.arg)} className={btn}>
              {t.icon}
            </button>
          ))
        )}
        <span className="mx-1 h-6 w-px bg-slate-200" />
        <select
          aria-label="Text style"
          title="Text style"
          defaultValue="p"
          onChange={(e) => {
            exec("formatBlock", e.target.value);
            e.target.value = "p";
          }}
          className="h-9 w-16 cursor-pointer rounded-lg bg-transparent px-1 text-sm font-semibold text-slate-600 outline-none hover:bg-slate-100"
        >
          <option value="p">Tт</option>
          <option value="h3">Heading</option>
          <option value="p">Normal</option>
        </select>
        {GROUPS.slice(1).map((g, i) => (
          <span key={i} className="flex items-center gap-1">
            <span className="mx-1 h-6 w-px bg-slate-200" />
            {g.map((t) => (
              <button key={t.title} type="button" title={t.title} aria-label={t.title} onMouseDown={keep} onClick={() => exec(t.cmd, t.arg)} className={btn}>
                {t.icon}
              </button>
            ))}
          </span>
        ))}
        <span className="mx-1 h-6 w-px bg-slate-200" />
        <button type="button" title="Link" aria-label="Link" onMouseDown={keep} onClick={link} className={btn}>
          <LinkIcon size={I} />
        </button>
      </div>
    </div>
  );
}
