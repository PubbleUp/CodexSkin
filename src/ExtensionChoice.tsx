import { useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

type ChoiceProps = {
  id: string;
  label: string;
  value: string;
  options: [string, string][];
  placeholder?: string;
  onChange: (value: string) => void;
};

// An editable field accepts custom values as well as the suggested options.
export function ExtensionChoice({
  id,
  label,
  value,
  options,
  placeholder,
  onChange,
}: ChoiceProps) {
  const editable = placeholder !== undefined;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const [above, setAbove] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const selected = options.findIndex(([key]) => key === value);
  const items = query
    ? options.filter(([, text]) => text.toLowerCase().includes(query))
    : options;
  const expanded = open && items.length > 0;

  function show() {
    setQuery("");
    setActive(selected);
    setOpen(true);
  }
  function choose(key: string) {
    onChange(key);
    setOpen(false);
  }
  useLayoutEffect(() => {
    if (!expanded) return;
    function position() {
      const rect = input.current!.getBoundingClientRect();
      const space = window.innerHeight - rect.bottom;
      setAbove(
        space < Math.min(208, list.current!.scrollHeight + 12) &&
          rect.top > space,
      );
    }
    position();
    window.addEventListener("resize", position);
    return () => window.removeEventListener("resize", position);
  }, [expanded, items.length]);
  useLayoutEffect(() => {
    const menu = list.current;
    const row = menu?.children[active] as HTMLElement | undefined;
    if (!menu || !row) return;
    const bottom = row.offsetTop + row.offsetHeight;
    if (row.offsetTop < menu.scrollTop) menu.scrollTop = row.offsetTop;
    else if (bottom > menu.scrollTop + menu.clientHeight)
      menu.scrollTop = bottom - menu.clientHeight;
  }, [expanded, active, above]);

  return (
    <div className="ext-choice">
      <label htmlFor={id}>{label}</label>
      <div className="choice-anchor">
        <input
          ref={input}
          id={id}
          role={options.length ? "combobox" : undefined}
          readOnly={!editable}
          spellCheck={false}
          autoComplete="off"
          aria-expanded={options.length ? expanded : undefined}
          aria-controls={expanded ? id + "-options" : undefined}
          aria-activedescendant={
            expanded && active >= 0 ? id + "-" + active : undefined
          }
          aria-autocomplete={editable ? "list" : "none"}
          placeholder={placeholder}
          value={editable ? value : (options[selected]?.[1] ?? "")}
          onBlur={() => setOpen(false)}
          onClick={() => {
            if (expanded) setOpen(false);
            else if (options.length) show();
          }}
          onChange={(event) => {
            const next = event.target.value;
            onChange(next);
            setQuery(next.trim().toLowerCase());
            setActive(-1);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || !options.length) return;
            const key = event.key;
            if (key === "Escape" && open) {
              setOpen(false);
            } else if (key === "Enter" || (!editable && key === " ")) {
              if (!expanded) show();
              else if (items[active]) choose(items[active][0]);
              else setOpen(false);
            } else if (key === "ArrowDown" || key === "ArrowUp") {
              if (!expanded) show();
              else if (key === "ArrowDown")
                setActive(Math.min(active + 1, items.length - 1));
              else
                setActive(
                  active < 0 ? items.length - 1 : Math.max(active - 1, 0),
                );
            } else if (
              !editable &&
              expanded &&
              (key === "Home" || key === "End")
            ) {
              setActive(key === "Home" ? 0 : items.length - 1);
            } else return;
            event.preventDefault();
          }}
        />
        {!!options.length && <ChevronDown aria-hidden="true" />}
        {expanded && (
          <ul
            ref={list}
            id={id + "-options"}
            role="listbox"
            aria-label={label}
            className="choice-options"
            data-above={above}
            onMouseDown={(event) => event.preventDefault()}
          >
            {items.map(([key, text], index) => (
              <li
                key={key}
                id={id + "-" + index}
                role="option"
                aria-selected={key === value}
                data-active={index === active}
                title={text}
                onMouseMove={() => setActive(index)}
                onClick={() => choose(key)}
              >
                <span>{text}</span>
                {key === value && <Check aria-hidden="true" />}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
