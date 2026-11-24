import { For } from 'solid-js';
import { TextAttributes } from '@opentui/core';
import { useHover } from './Sidebar.js';
import { theme } from './theme.js';

/** What a button does: runs `command`, or (with `fill`) puts it in the prompt for you to finish. */
export interface Btn {
  label: string;
  command: string;
  fill?: boolean;
  /** something other than a command (a panel to show or hide): done instead of running `command` */
  run?: () => void;
  /** what it does, shown for the one the pointer is on */
  hint?: string;
}

function Button(props: { btn: Btn; onPick: (b: Btn) => void; onHover: (b: Btn | undefined) => void }) {
  const hover = useHover('pointer');
  return (
    <box
      flexShrink={0}
      marginRight={1}
      paddingLeft={1}
      paddingRight={1}
      backgroundColor={hover.over() ? theme.brand : theme.quoteBg}
      onMouseOver={() => {
        hover.handlers.onMouseOver();
        props.onHover(props.btn);
      }}
      onMouseOut={() => {
        hover.handlers.onMouseOut();
        props.onHover(undefined);
      }}
      onMouseDown={() => props.onPick(props.btn)}
    >
      <text fg={hover.over() ? theme.quoteBg : theme.fg} attributes={hover.over() ? TextAttributes.BOLD : 0}>
        {props.btn.label}
      </text>
    </box>
  );
}

/**
 * The things worth one click from where you are, as buttons under the conversation: the same commands, so that what a click does is
 * what typing it would. They wrap onto a second line when the window is narrow.
 */
export function ButtonBar(props: { /** the width of the conversation: what is left of the window after the panels */ width: number; buttons: Btn[]; onPick: (b: Btn) => void; hint?: string; onHover: (b: Btn | undefined) => void }) {
  // rows of buttons that fit the width of the conversation (the side panels take some of it)
  const rows = () => {
    const room = Math.max(30, props.width);
    const out: Btn[][] = [[]];
    let used = 0;
    for (const b of props.buttons) {
      const w = b.label.length + 3;
      if (used + w > room && out[out.length - 1]!.length) {
        out.push([]);
        used = 0;
      }
      out[out.length - 1]!.push(b);
      used += w;
    }
    return out;
  };
  return (
    <box flexDirection="column" flexShrink={0}>
      <For each={rows()}>
        {(row) => (
          <box flexDirection="row" flexShrink={0}>
            <For each={row}>{(b) => <Button btn={b} onPick={props.onPick} onHover={props.onHover} />}</For>
          </box>
        )}
      </For>
      <text fg={theme.faint}>{props.hint ?? ' '}</text>
    </box>
  );
}
