import { expect, test } from "bun:test";
import type { ExtensionAPI, SessionInfo } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey } from "@earendil-works/pi-tui";
import latestOutputPager, { askAgent, currentSessionPages, formatClipboardQuote, LatestOutputPager, questionAnswerChoicesFromEntries, resolveViKey } from "../latest-output-pager";

function makePager(paragraphs = 200) {
	const text = Array.from({ length: paragraphs }, (_, i) => `line ${i}`).join("\n\n");
	const pager = new LatestOutputPager(
		() => 30,
		[{ title: "test", getText: () => text }],
		0,
		{ fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3],
		() => {},
	);
	pager.render(120);
	return pager as unknown as {
		handleInput(data: string): void;
		render(width: number): string[];
		scroll: number;
		maxScroll(): number;
	};
}

test("count prefix accumulates across digits, then drives j/k", () => {
	let pending = "";
	for (const digit of "12") {
		const result = resolveViKey(digit, pending);
		expect(result).toEqual({ pending: expect.any(String) });
		pending = (result as { pending: string }).pending;
	}
	expect(pending).toBe("12");
	expect(resolveViKey("j", pending)).toEqual({ kind: "scroll", unit: "line", dir: 1, count: 12 });
	expect(resolveViKey("k", "5")).toEqual({ kind: "scroll", unit: "line", dir: -1, count: 5 });
});

test("bare 0 is a no-op; 0 after a count extends it", () => {
	expect(resolveViKey("0", "")).toBeUndefined();
	expect(resolveViKey("0", "1")).toEqual({ pending: "10" });
});

test("paging and goto keys", () => {
	expect(resolveViKey(" ", "")).toEqual({ kind: "scroll", unit: "full", dir: 1, count: 1 });
	expect(resolveViKey("b", "2")).toEqual({ kind: "scroll", unit: "full", dir: -1, count: 2 });
	expect(resolveViKey("g", "")).toEqual({ kind: "goto", line: "top" });
	expect(resolveViKey("G", "")).toEqual({ kind: "goto", line: "bottom" });
	expect(resolveViKey("G", "1")).toEqual({ kind: "goto", line: 1 });
	expect(resolveViKey("G", "42")).toEqual({ kind: "goto", line: 42 });
});

test("unrelated keys leave the count prefix for the caller to clear", () => {
	expect(resolveViKey("q", "5")).toBeUndefined();
	expect(resolveViKey("c", "5")).toBeUndefined();
});

test("pager scrolls vi-style: counts, g/G, ctrl+u/d, page keys", () => {
	const pager = makePager();
	// The TUI renders between keypresses, which is what repopulates the cached
	// line count that maxScroll() needs, so mirror that here.
	const press = (key: string) => {
		pager.render(120);
		pager.handleInput(key);
		return pager.scroll;
	};

	const max = pager.maxScroll();
	expect(max).toBeGreaterThan(50);

	expect(press("G")).toBe(max);
	expect(press("g")).toBe(0);

	press("5");
	expect(press("j")).toBe(5);
	expect(press("k")).toBe(4); // the 5 was consumed by the previous key

	press("3");
	expect(press("G")).toBe(2); // 3G = line 3
	press("1");
	expect(press("G")).toBe(0); // 1G = top

	const half = press("\x04"); // ctrl+d half page down
	expect(half).toBeGreaterThan(0);
	expect(press("\x15")).toBe(0); // ctrl+u half page up

	const full = press(" ");
	expect(full).toBeGreaterThan(half);
	expect(press("b")).toBe(0);

	// dedicated keys and their shift/ctrl variants page the same way
	for (const key of ["\x1b[6~", "\x1b[6$", "\x1b[6^", "\x06"]) {
		press("g");
		expect(press(key)).toBe(full);
	}
	for (const key of ["\x1b[5~", "\x1b[5$", "\x1b[5^", "\x02"]) {
		press("g");
		press(" ");
		expect(press(key)).toBe(0);
	}

	expect(press("\x1b[F")).toBe(max); // end
	expect(press("\x1b[H")).toBe(0); // home
});

test("live insert: the new answer is appended last and the page being read keeps its position", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	const pages = [
		{ title: "01. first", getText: () => "first answer" },
		{ title: "02. second", getText: () => "second answer" },
	];
	const pager = new LatestOutputPager(() => 30, pages, 1, theme, () => {});

	const before = pager.render(120);
	expect(before[1]).toContain("02. second");
	expect(before[1]).toContain("[2/2]");

	pager.appendPage({ title: "03. newest", getText: () => "newest answer" });

	const after = pager.render(120);
	expect(after[1]).toContain("02. second"); // same content, same position
	expect(after[1]).toContain("[2/3]");
	expect(after.join("\n")).toContain("second answer");
	expect(after.join("\n")).not.toContain("newest answer");
});

test("a opens the follow-up input; Enter sends it and the page stays put", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	const sent: string[] = [];
	const pager = new LatestOutputPager(
		() => 20,
		[
			{ title: "01. first", getText: () => "first answer" },
			{ title: "02. second", getText: () => "second answer" },
		],
		1,
		theme,
		() => {},
		async (question) => {
			sent.push(question);
			return undefined;
		},
	);

	expect(pager.render(120).join("\n")).not.toContain("Ask a follow-up");
	pager.handleInput("a");
	expect(pager.render(120).join("\n")).toContain("Ask a follow-up");

	for (const char of "why?") pager.handleInput(char);
	expect(pager.render(120).join("\n")).toContain("why?");

	pager.handleInput("\r"); // Enter
	expect(sent).toEqual(["why?"]);

	const after = pager.render(120);
	expect(after.join("\n")).not.toContain("Ask a follow-up");
	expect(after[1]).toContain("02. second"); // still reading the same page
	expect(after.join("\n")).toContain("Question sent");
});

test("formatClipboardQuote prefixes every line, keeps indentation and blank lines as bare \">\"", () => {
	expect(formatClipboardQuote("  alpha\r\n\nbeta  \n")).toBe(">   alpha\n>\n> beta");
	expect(formatClipboardQuote("   \n\t")).toBe("");
});

test("A opens the follow-up input quoting the clipboard; Enter sends quote + question", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	const sent: string[] = [];
	const pager = new LatestOutputPager(
		() => 20,
		[{ title: "01. first", getText: () => "first answer" }],
		0,
		theme,
		() => {},
		async (question) => {
			sent.push(question);
			return undefined;
		},
		() => {},
		() => ({ ok: true, text: "line one\nline two\n" }),
	);

	pager.handleInput("A");
	expect(pager.render(120).join("\n")).toContain("Quoting: line one … (+1 line)");
	expect(pager.render(120).join("\n")).not.toContain("Quoting: \x1b");

	for (const char of "why?") pager.handleInput(char);
	expect(pager.render(120).join("\n")).toContain("why?");
	pager.handleInput("\r"); // Enter
	expect(sent).toEqual(["> line one\n> line two\n\nwhy?"]);
});

test("A then Enter with no typed question sends the quote alone; Esc clears it", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	const sent: string[] = [];
	const pager = new LatestOutputPager(
		() => 20,
		[{ title: "01. first", getText: () => "first answer" }],
		0,
		theme,
		() => {},
		async (question) => {
			sent.push(question);
			return undefined;
		},
		() => {},
		() => ({ ok: true, text: "quoted line" }),
	);

	pager.handleInput("A");
	pager.handleInput("\x1b"); // Esc cancels and drops the quote
	pager.handleInput("a");
	pager.handleInput("plain");
	pager.handleInput("\r");
	expect(sent).toEqual(["plain"]);

	pager.handleInput("A");
	pager.handleInput("\r");
	expect(sent[1]).toBe("> quoted line");
});

test("V selects rendered lines; a quotes the selection and Esc cancels it instead of quitting", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	const sent: string[] = [];
	let closed = false;
	const text = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n\n");
	const pager = new LatestOutputPager(
		() => 20,
		[{ title: "01. first", getText: () => text }],
		0,
		theme,
		() => {
			closed = true;
		},
		async (question) => {
			sent.push(question);
			return undefined;
		},
	);

	pager.render(120);
	pager.handleInput("V");
	pager.handleInput("j");
	const lines = (pager as unknown as { getMarkdownLines(width: number): string[] }).getMarkdownLines(116);
	const expected = lines.slice(0, 2).map((line) => line.replace(/\x1b\[[0-9;]*m/g, "").trimEnd()).join("\n");
	expect(pager.render(120).join("\n")).toContain("VISUAL:");

	pager.handleInput("a");
	expect(pager.render(120).join("\n")).toContain("Quoting: line 0");
	for (const char of "why?") pager.handleInput(char);
	pager.handleInput("\r");
	expect(sent).toEqual([`${formatClipboardQuote(expected)}\n\nwhy?`]);

	// Esc in visual mode cancels the selection, it does not close the pager.
	pager.render(120);
	pager.handleInput("V");
	expect(pager.render(120).join("\n")).toContain("VISUAL:");
	pager.handleInput("\x1b");
	expect(closed).toBe(false);
	expect(pager.render(120).join("\n")).not.toContain("VISUAL:");

	// A count typed in visual mode must not leak past Esc into the next motion.
	pager.handleInput("g");
	pager.handleInput("V");
	pager.handleInput("3");
	pager.handleInput("\x1b");
	pager.render(120);
	pager.handleInput("j");
	expect((pager as unknown as { scroll: number }).scroll).toBe(1);
});

test("A quotes the clipboard even with a V selection; a quotes only the selection", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	const sent: string[] = [];
	const pager = new LatestOutputPager(
		() => 20,
		[{ title: "01. first", getText: () => "alpha\n\nbeta\n\ngamma" }],
		0,
		theme,
		() => {},
		async (question) => {
			sent.push(question);
			return undefined;
		},
		() => {},
		() => ({ ok: true, text: "stale clipboard" }),
	);

	pager.render(120);
	pager.handleInput("V");
	pager.handleInput("A");
	pager.handleInput("\r");
	expect(sent.length).toBe(1);
	expect(sent[0]).toBe("> stale clipboard");

	// "a" with no selection asks unquoted.
	pager.render(120);
	pager.handleInput("a");
	pager.handleInput("plain");
	pager.handleInput("\r");
	expect(sent[1]).toBe("plain");
});

test("a quotes the mouse text selection, and the V selection wins over it", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	const sent: string[] = [];
	let mouseSelection: string | undefined = "line one\nline two";
	const pager = new LatestOutputPager(
		() => 20,
		[{ title: "01. first", getText: () => "alpha\n\nbeta\n\ngamma" }],
		0,
		theme,
		() => {},
		async (question) => {
			sent.push(question);
			return undefined;
		},
		() => {},
		() => ({ ok: true, text: "stale clipboard" }),
		() => ({ ok: true, command: "test" }),
		() => mouseSelection,
	);

	pager.render(120);
	pager.handleInput("a");
	expect(pager.render(120).join("\n")).toContain("Quoting: line one");
	pager.handleInput("\r");
	expect(sent).toEqual([formatClipboardQuote("line one\nline two")]);

	// The keyboard selection is quoted instead of the mouse selection.
	pager.render(120);
	pager.handleInput("V");
	pager.handleInput("a");
	expect(pager.render(120).join("\n")).toContain("Quoting: alpha");
	pager.handleInput("\r");
	expect(sent.length).toBe(2);
	expect(sent[1]).toContain("> alpha");

	// No selection at all: the input opens unquoted.
	mouseSelection = undefined;
	pager.render(120);
	pager.handleInput("a");
	expect(pager.render(120).join("\n")).not.toContain("Quoting:");
	pager.handleInput("why?");
	pager.handleInput("\r");
	expect(sent[2]).toBe("why?");
});

test("a consumes the mouse selection; whitespace only reports it instead of opening the input", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	let mouseSelection: string | undefined;
	let resets = 0;
	const pager = new LatestOutputPager(
		() => 20,
		[
			{ title: "01. first", getText: () => "alpha\n\nbeta" },
			{ title: "02. second", getText: () => "second page" },
		],
		0,
		theme,
		() => {},
		async () => undefined,
		() => {},
		() => ({ ok: true, text: "stale clipboard" }),
		() => ({ ok: true, command: "test" }),
		() => mouseSelection,
		() => {
			resets++;
			mouseSelection = undefined;
		},
	);
	// The constructor's first page load clears any selection too.
	resets = 0;
	mouseSelection = "dragged";

	pager.render(120);
	pager.handleInput("a");
	expect(resets).toBe(1);
	expect(mouseSelection).toBeUndefined();
	expect(pager.render(120).join("\n")).toContain("Quoting: dragged");
	pager.handleInput("\x1b"); // Esc closes the ask without sending

	// A page switch drops the screen selection, whose rows no longer match.
	mouseSelection = "stale";
	pager.handleInput("\x1b[C"); // right arrow
	expect(resets).toBe(2);

	// A whitespace-only drag reads as a selection but quotes to nothing.
	mouseSelection = "  \n\t";
	pager.handleInput("a");
	expect(resets).toBe(3);
	const rendered = pager.render(120).join("\n");
	expect(rendered).toContain("Selection is empty");
	expect(rendered).not.toContain("Ask a follow-up");
});

test("switching pages clears the V selection", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	const sent: string[] = [];
	const pager = new LatestOutputPager(
		() => 20,
		[
			{ title: "01. first", getText: () => "first answer" },
			{ title: "02. second", getText: () => "second answer" },
		],
		0,
		theme,
		() => {},
		async (question) => {
			sent.push(question);
			return undefined;
		},
	);

	pager.render(120);
	pager.handleInput("V");
	pager.handleInput("\x1b[C"); // right arrow
	pager.handleInput("a");
	for (const char of "plain?") pager.handleInput(char);
	pager.handleInput("\r");
	expect(sent).toEqual(["plain?"]);
});

test("V selection reaches the last line of a long page and the bottom of a short one", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	const sent: string[] = [];
	const text = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n\n");
	const pager = new LatestOutputPager(
		() => 20,
		[{ title: "01. first", getText: () => text }],
		0,
		theme,
		() => {},
		async (question) => {
			sent.push(question);
			return undefined;
		},
	);
	pager.render(120);
	const lines = (pager as unknown as { getMarkdownLines(width: number): string[] }).getMarkdownLines(116);
	const last = lines[lines.length - 1].replace(/\x1b\[[0-9;]*m/g, "").trim();
	pager.handleInput("V");
	pager.handleInput("G");
	expect(pager.render(120).join("\n")).toContain(`${lines.length} lines selected`);
	pager.handleInput("a");
	pager.handleInput("\r");
	expect(sent[0]).toContain(`> ${last}`);

	// Page shorter than the screen: j still extends past the first line.
	const shortSent: string[] = [];
	const shortPager = new LatestOutputPager(
		() => 20,
		[{ title: "01. first", getText: () => "alpha\n\nbeta\n\ngamma" }],
		0,
		theme,
		() => {},
		async (question) => {
			shortSent.push(question);
			return undefined;
		},
	);
	shortPager.render(120);
	const shortLines = (shortPager as unknown as { getMarkdownLines(width: number): string[] }).getMarkdownLines(116);
	shortPager.handleInput("V");
	shortPager.handleInput("j");
	shortPager.handleInput("j");
	shortPager.handleInput("a");
	shortPager.handleInput("\r");
	const expected = shortLines.slice(0, 3).map((line) => line.replace(/\x1b\[[0-9;]*m/g, "").trimEnd()).join("\n");
	expect(shortSent[0]).toBe(formatClipboardQuote(expected));
});

test("V highlights selected lines with selectedBg and y copies the blockquote", () => {
	const written: string[] = [];
	const theme = {
		fg: (_style: string, value: string) => value,
		bg: (style: string, value: string) => `<${style}>${value}</>`,
	} as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	const text = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n\n");
	const pager = new LatestOutputPager(
		() => 20,
		[{ title: "01. first", getText: () => text }],
		0,
		theme,
		() => {},
		undefined,
		() => {},
		() => ({ ok: true, text: "" }),
		(content) => {
			written.push(content);
			return { ok: true, command: "test" };
		},
	);
	pager.render(120);
	const lines = (pager as unknown as { getMarkdownLines(width: number): string[] }).getMarkdownLines(116);
	pager.handleInput("V");
	expect(pager.render(120).join("\n")).toContain("<selectedBg>");
	pager.handleInput("j");
	pager.handleInput("y");
	const expected = lines.slice(0, 2).map((line) => line.replace(/\x1b\[[0-9;]*m/g, "").trimEnd()).join("\n");
	expect(written).toEqual([formatClipboardQuote(expected)]);
});

test("resizing the pager drops the V selection", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	const pager = new LatestOutputPager(
		() => 20,
		[{ title: "01. first", getText: () => "alpha\n\nbeta" }],
		0,
		theme,
		() => {},
	);
	expect(pager.render(120).join("\n")).not.toContain("VISUAL:");
	pager.handleInput("V");
	expect(pager.render(120).join("\n")).toContain("VISUAL:");
	pager.render(100);
	expect(pager.render(100).join("\n")).not.toContain("VISUAL:");
});

test("A sanitises a clipboard read error into the help line", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	const pager = new LatestOutputPager(
		() => 20,
		[{ title: "01. first", getText: () => "first answer" }],
		0,
		theme,
		() => {},
		async () => undefined,
		() => {},
		() => ({ ok: false, error: "boom \x1b[31mred\x1b[0m\nnext" }),
	);

	pager.handleInput("A");
	const rendered = pager.render(120).join("\n");
	expect(rendered).toContain("Clipboard read failed: boom red next");
	expect(rendered).not.toContain("\x1b[31m");
});

test("A with an empty clipboard reports it and does not open the ask input", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	const pager = new LatestOutputPager(
		() => 20,
		[{ title: "01. first", getText: () => "first answer" }],
		0,
		theme,
		() => {},
		async () => undefined,
		() => {},
		() => ({ ok: true, text: "  \n" }),
	);

	pager.handleInput("A");
	const rendered = pager.render(120).join("\n");
	expect(rendered).toContain("Clipboard is empty");
	expect(rendered).not.toContain("Enter sends quote + question");
});

test("escape cancels the follow-up input without sending", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	const sent: string[] = [];
	const pager = new LatestOutputPager(
		() => 20,
		[{ title: "01. first", getText: () => "first answer" }],
		0,
		theme,
		() => {},
		async (question) => {
			sent.push(question);
			return undefined;
		},
	);

	pager.handleInput("a");
	const focused = (pager as unknown as { askInput: { focused: boolean } }).askInput;
	expect(focused.focused).toBe(true); // drives the hardware cursor / IME anchor
	pager.handleInput("d");
	pager.handleInput("\x1b"); // Escape
	expect(focused.focused).toBe(false);
	expect(pager.render(120).join("\n")).not.toContain("Ask a follow-up");
	pager.handleInput("\r"); // Enter on a closed input must not submit anything
	expect(sent).toEqual([]);
});

test("e expands the question header to the full question; Esc collapses it instead of quitting", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	let quits = 0;
	const fullQuestion = "Why does the Terraform plan show a diff on the tags, and what else changes when the provider is upgraded across every workspace in the estate?";
	const pager = new LatestOutputPager(
		() => 20,
		[{ title: "01. Why does the Terraform plan show… · current", question: fullQuestion, getText: () => "the answer" }],
		0,
		theme,
		() => {
			quits++;
		},
	);

	const collapsed = pager.render(120).join("\n");
	expect(collapsed).toContain("01. Why does the Terraform plan show…");
	expect(collapsed).not.toContain("provider is upgraded");

	pager.handleInput("e");
	const expanded = pager.render(120).join("\n");
	const expandedPlain = expanded.replace(/[│\n]+/g, " ").replace(/\s+/g, " ");
	expect(expandedPlain).toContain("provider is upgraded across every workspace in the estate");
	expect(expanded).toContain("the answer"); // the page itself stays put

	pager.handleInput("\x1b"); // Esc collapses, does not quit
	expect(quits).toBe(0);
	const back = pager.render(120).join("\n");
	expect(back).toContain("01. Why does the Terraform plan show…");
	expect(back).not.toContain("provider is upgraded");

	pager.handleInput("\x1b"); // Esc again quits
	expect(quits).toBe(1);
});

test("expanded header is capped to the terminal, resets on navigation, and e is a no-op without a question", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	const hugeQuestion = Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ");
	const huge = new LatestOutputPager(() => 20, [{ title: "01. big", question: hugeQuestion, getText: () => "answer" }], 0, theme, () => {});
	huge.handleInput("e");
	const lines = huge.render(120);
	expect(lines.length).toBeLessThanOrEqual(20); // never overflows the terminal rows
	expect(lines.join("\n")).toContain("…");

	let quits = 0;
	const two = new LatestOutputPager(
		() => 20,
		[
			{ title: "01. first short", question: "full first question", getText: () => "one" },
			{ title: "02. second short", question: "full second question", getText: () => "two" },
		],
		0,
		theme,
		() => {
			quits++;
		},
	);
	two.handleInput("e");
	expect(two.render(120).join("\n")).toContain("full first question");
	two.handleInput("\x1b[C"); // right arrow resets the expanded header
	expect(two.render(120).join("\n")).not.toContain("full second question");

	const noQuestion = new LatestOutputPager(() => 20, [{ title: "01. plain", getText: () => "answer" }], 0, theme, () => {
		quits++;
	});
	noQuestion.handleInput("e"); // nothing to expand
	noQuestion.handleInput("\x1b"); // so Esc quits straight away
	expect(quits).toBe(1);
});

test("after the follow-up answer is inserted, it is the last page", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	const pager = new LatestOutputPager(
		() => 20,
		[{ title: "01. first", getText: () => "first answer" }],
		0,
		theme,
		() => {},
		async () => undefined,
	);

	pager.render(120);
	pager.appendPage({ title: "02. follow-up", getText: () => "follow-up answer" });
	expect(pager.render(120).join("\n")).not.toContain("follow-up answer");

	pager.handleInput("\x1b[C"); // right arrow
	expect(pager.render(120).join("\n")).toContain("follow-up answer");
});

test("a send failure is reported and repaints", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	let repainted = 0;
	const pager = new LatestOutputPager(
		() => 20,
		[{ title: "01. first", getText: () => "first answer" }],
		0,
		theme,
		() => {},
		async () => {
			throw new Error("no model is selected, so nothing can answer");
		},
		() => {
			repainted++;
		},
	);

	pager.handleInput("a");
	pager.handleInput("x");
	pager.handleInput("\r");
	return Promise.resolve().then(() => {
		expect(repainted).toBe(1);
		expect(pager.render(120).join("\n")).toContain("Send failed: no model is selected");
	});
});

test("a works on a page that failed to load", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	const sent: string[] = [];
	const pager = new LatestOutputPager(
		() => 20,
		[
			{
				title: "01. broken",
				getText: () => {
					throw new Error("boom");
				},
			},
		],
		0,
		theme,
		() => {},
		async (question) => {
			sent.push(question);
			return undefined;
		},
	);

	expect(pager.render(120).join("\n")).toContain("Could not load conversation");
	pager.handleInput("a");
	expect(pager.render(120).join("\n")).toContain("Ask a follow-up");
	pager.handleInput("x");
	pager.handleInput("\r");
	expect(sent).toEqual(["x"]);
});

function dialogEntries() {
	return [
		{ id: "u1", type: "message", timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: "question one" } },
		{ id: "a1", type: "message", timestamp: "2026-01-01T00:00:01Z", message: { role: "assistant", content: "answer one" } },
	];
}

type FakeEntry = {
	id: string;
	parentId: string | null;
	type: string;
	timestamp: string;
	message: { role: string; content: unknown };
};
type FakeNode = { entry: FakeEntry; children: FakeNode[] };

// A branched session: u1/a1, then two branches off a1 (u2/a2a, u3/a2b). The
// stub has no file behind it, which is the point: the leaf is whatever tree
// navigation left the live session on, not the last line written.
const branchedEntries: FakeEntry[] = [
	{ id: "u1", parentId: null, type: "message", timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: "question one" } },
	{ id: "a1", parentId: "u1", type: "message", timestamp: "2026-01-01T00:00:01Z", message: { role: "assistant", content: "answer one" } },
	{ id: "u2", parentId: "a1", type: "message", timestamp: "2026-01-01T00:01:00Z", message: { role: "user", content: "question two" } },
	{ id: "a2a", parentId: "u2", type: "message", timestamp: "2026-01-01T00:01:01Z", message: { role: "assistant", content: "answer two A" } },
	{ id: "u3", parentId: "a1", type: "message", timestamp: "2026-01-01T00:02:00Z", message: { role: "user", content: "question three" } },
	{ id: "a2b", parentId: "u3", type: "message", timestamp: "2026-01-01T00:02:01Z", message: { role: "assistant", content: "answer two B" } },
];

function branchedSession(leafId: string | null, entries: FakeEntry[] = branchedEntries) {
	const children = new Map<string | null, FakeEntry[]>();
	for (const entry of entries) children.set(entry.parentId, [...(children.get(entry.parentId) ?? []), entry]);
	const node = (entry: FakeEntry): FakeNode => ({ entry, children: (children.get(entry.id) ?? []).map(node) });
	const byId = new Map(entries.map((entry) => [entry.id, entry]));

	return {
		getBranch: () => {
			const path: FakeEntry[] = [];
			for (let entry = leafId ? byId.get(leafId) : undefined; entry; entry = entry.parentId ? byId.get(entry.parentId) : undefined) path.unshift(entry);
			return path;
		},
		getTree: () => (children.get(null) ?? []).map(node),
	};
}

test("pages follow /utree reading order and include every branch", () => {
	const { pages } = currentSessionPages(branchedSession("a2b"), "/s.jsonl");
	expect(pages.map((page) => page.answer)).toEqual(["answer one", "answer two A", "answer two B"]);
	expect(pages.map((page) => page.entryId)).toEqual(["a1", "a2a", "a2b"]);
});

test("the pager opens on the leaf the user is on, not at the last line of the session file", () => {
	// Tree navigation left the user back on a1, though the file ends at a2b.
	const onA1 = currentSessionPages(branchedSession("a1"), "/s.jsonl");
	expect(onA1.index).toBe(0);
	expect(onA1.pages[onA1.index].answer).toBe("answer one");

	const onA2b = currentSessionPages(branchedSession("a2b"), "/s.jsonl");
	expect(onA2b.index).toBe(2);
	expect(onA2b.pages[onA2b.index].answer).toBe("answer two B");
	// One step back is the previous answer in the conversation.
	expect(onA2b.pages[onA2b.index - 1].answer).toBe("answer two A");
});

test("a leaf on an unanswered question opens the answer before it", () => {
	const { pages, index } = currentSessionPages(branchedSession("u3"), "/s.jsonl");
	expect(pages[index].answer).toBe("answer two A");
});

test("no conversation entry on the live branch starts at the first page", () => {
	const { pages, index } = currentSessionPages(branchedSession(null), "/s.jsonl");
	expect(pages.length).toBeGreaterThan(1);
	expect(index).toBe(0);
});

test("an image-only prompt still closes the question before it", () => {
	// u2 carries no text: the answer below it is the answer to u2, not to u1.
	const entries: FakeEntry[] = [
		{ id: "u1", parentId: null, type: "message", timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: "question one" } },
		{ id: "a1", parentId: "u1", type: "message", timestamp: "2026-01-01T00:00:01Z", message: { role: "assistant", content: "answer one" } },
		{ id: "u2", parentId: "a1", type: "message", timestamp: "2026-01-01T00:01:00Z", message: { role: "user", content: [{ type: "image", data: "x", mimeType: "image/png" }] } },
		{ id: "a2", parentId: "u2", type: "message", timestamp: "2026-01-01T00:01:01Z", message: { role: "assistant", content: "answer to the screenshot" } },
	];
	const { pages } = currentSessionPages(branchedSession("a2", entries), "/s.jsonl");
	expect(pages.map((page) => page.answer)).toEqual(["answer one"]);
});

test("a current-session answer carries the entry it ends at, even before the session is listed", () => {
	const fromCurrent = questionAnswerChoicesFromEntries(dialogEntries(), undefined, "/s.jsonl", false);
	expect(fromCurrent).toHaveLength(1);
	expect(fromCurrent[0].entryId).toBe("a1");
	expect(fromCurrent[0].label).toContain(" · current");
	expect(fromCurrent[0].question).toBe("question one");
});

test("an answer from another session file carries no entry id", () => {
	const foreign = { path: "/other.jsonl", name: "other", modified: new Date(0) } as unknown as SessionInfo;
	const choices = questionAnswerChoicesFromEntries(dialogEntries(), foreign, "/s.jsonl", false);
	expect(choices).toHaveLength(1);
	expect(choices[0].entryId).toBeUndefined();
});

// End-to-end wiring: the extension factory -> shortcut -> pager -> pi.sendUserMessage.
function fakePi() {
	const shortcuts = new Map<string, (ctx: unknown) => unknown>();
	const commands = new Map<string, (args: string, ctx: unknown) => unknown>();
	const events = new Map<string, (event: unknown, ctx: unknown) => unknown>();
	const sent: Array<{ text: string; options: unknown }> = [];
	const order: string[] = [];
	return {
		pi: {
			on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => events.set(name, handler),
			registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => unknown }) => commands.set(name, options.handler),
			registerShortcut: (key: string, options: { handler: (ctx: unknown) => unknown }) => shortcuts.set(key, options.handler),
			sendUserMessage: (text: string, options?: unknown) => {
				sent.push({ text, options });
				order.push(`send:${text}`);
			},
		},
		shortcuts,
		commands,
		events,
		sent,
		order,
	};
}

test("wiring: a quotes the fullscreen mouse selection and consumes it", async () => {
	const { pi, events, commands, sent } = fakePi();
	latestOutputPager(pi as unknown as ExtensionAPI);
	await events.get("agent_end")!(
		{ messages: [{ role: "assistant", content: "drag text here" }] },
		{ sessionManager: { getBranch: () => [] }, ui: { notify: () => {} }, isIdle: () => true, mode: "tui", cwd: "/tmp" },
	);

	let selection: string | undefined;
	let resets = 0;
	let component: { render(width: number): string[]; handleInput(data: string): void } | undefined;
	const tui = {
		terminal: { rows: 20 },
		requestRender: () => {},
		hasActiveSelection: () => selection !== undefined,
		getActiveSelectionText: () => selection,
		resetTextSelection: () => {
			resets++;
			selection = undefined;
		},
	};
	await commands.get("latest-output")!("", {
		mode: "tui",
		cwd: "/tmp",
		model: { id: "m" },
		isIdle: () => true,
		ui: {
			notify: () => {},
			setStatus: () => {},
			setWidget: () => {},
			custom: async (factory: (...args: unknown[]) => unknown) => {
				const fakeTheme = { fg: (_style: string, value: string) => value };
				component = factory(tui, fakeTheme, {}, () => {}) as typeof component;
				return undefined;
			},
		},
		sessionManager: { getSessionFile: () => undefined, getBranch: () => [], getLeafId: () => null },
	});
	component!.render(120);
	resets = 0;
	selection = "drag text here";
	component!.handleInput("a");
	expect(component!.render(120).join("\n")).toContain("Quoting: drag text here");
	expect(resets).toBe(1);
	expect(selection).toBeUndefined();
	component!.handleInput("\r");
	expect(sent).toEqual([{ text: "> drag text here", options: undefined }]);
});

test("wiring: the typed question reaches pi.sendUserMessage, idle or streaming", async () => {
	const { pi, events, commands, sent } = fakePi();
	latestOutputPager(pi as unknown as ExtensionAPI);

	// Short output, so agent_end records the latest text without auto-opening.
	await events.get("agent_end")!(
		{ messages: [{ role: "assistant", content: "hello" }] },
		{ sessionManager: { getBranch: () => [] }, ui: { notify: () => {} }, isIdle: () => true, mode: "tui", cwd: "/tmp" },
	);

	const open = async (ctx: Record<string, unknown>) => {
		let component: { render(width: number): string[]; handleInput(data: string): void } | undefined;
		const fullCtx = {
			mode: "tui",
			cwd: "/tmp",
			...ctx,
			ui: {
				notify: () => {},
				setStatus: () => {},
				setWidget: () => {},
				custom: async (factory: (...args: unknown[]) => unknown) => {
					component = factory(
						{ terminal: { rows: 20 }, requestRender: () => {} },
						{ fg: (_style: string, value: string) => value },
						{},
						() => {},
					) as typeof component;
					return undefined;
				},
			},
			sessionManager: { getSessionFile: () => undefined, getBranch: () => [], getLeafId: () => null },
		};
		await commands.get("latest-output")!("", fullCtx);
		return component!;
	};

	const idlePager = await open({ model: { id: "m" }, isIdle: () => true });
	idlePager.render(120);
	idlePager.handleInput("a");
	idlePager.handleInput("w");
	idlePager.handleInput("\r");
	expect(sent).toEqual([{ text: "w", options: undefined }]);

	const streamingPager = await open({ model: { id: "m" }, isIdle: () => false });
	streamingPager.render(120);
	streamingPager.handleInput("a");
	streamingPager.handleInput("y");
	streamingPager.handleInput("\r");
	expect(sent[1]).toEqual({ text: "y", options: { deliverAs: "followUp" } });

	const modellessPager = await open({ model: undefined, isIdle: () => true });
	modellessPager.render(120);
	modellessPager.handleInput("a");
	modellessPager.handleInput("z");
	modellessPager.handleInput("\r");
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(sent).toHaveLength(2); // rejected before reaching the agent
	expect(modellessPager.render(120).join("\n")).toContain("Send failed: no model is selected");
});

test("wiring: Option+Cmd+Up dispatches the command, because only a command ctx can move the leaf", async () => {
	const { pi, shortcuts, commands, sent } = fakePi();
	latestOutputPager(pi as unknown as ExtensionAPI);

	await shortcuts.get("ctrl+alt+up")!({
		mode: "tui",
		cwd: "/tmp",
		isIdle: () => true,
		ui: { notify: () => {}, custom: async () => {} },
		sessionManager: { getSessionFile: () => undefined, getBranch: () => [], getLeafId: () => null },
	});

	// The shortcut must dispatch, not open the pager: a shortcut ctx cannot navigate
	// the tree, so a follow-up asked from a pager it opened would lose its anchor.
	expect(sent).toEqual([{ text: "/latest-output --leaf", options: { expandPromptTemplates: true } }]);
	// The dispatched name must be a command this extension actually registers,
	// or pi would send the literal text to the model as a user message.
	expect(typeof commands.get(sent[0].text.slice(1).split(/\s+/)[0])).toBe("function");
});

test("wiring: Option+Cmd+Up opens the answers pager on the leaf the user is on", async () => {
	const { pi, commands } = fakePi();
	latestOutputPager(pi as unknown as ExtensionAPI);

	let component: { render(width: number): string[] } | undefined;
	const session = branchedSession("a2b");
	await commands.get("latest-output")!("--leaf", {
		mode: "tui",
		cwd: "/tmp",
		isIdle: () => true,
		sessionManager: { getSessionFile: () => "/tmp/s.jsonl", getBranch: session.getBranch, getTree: session.getTree },
		ui: {
			notify: () => {},
			custom: async (factory: (...args: unknown[]) => unknown) => {
				component = factory(
					{ terminal: { rows: 20 }, requestRender: () => {} },
					{ fg: (_style: string, value: string) => value },
					{},
					() => {},
				) as typeof component;
				return undefined;
			},
		},
	});

	// Page 3 of 3 is the answer at the leaf, not the first page.
	expect(component!.render(120)[1]).toContain("[3/3]");
	expect(component!.render(120).join("\n")).toContain("answer two B");
});

test("a follow-up is sent with the entry its page ends at", () => {
	const theme = { fg: (_style: string, value: string) => value } as unknown as ConstructorParameters<typeof LatestOutputPager>[3];
	const asks: Array<{ question: string; entryId?: string }> = [];
	const pager = new LatestOutputPager(
		() => 20,
		[
			{ title: "01. first", getText: () => "first answer", entryId: "e1" },
			{ title: "02. second", getText: () => "second answer", entryId: "e2" },
		],
		0,
		theme,
		() => {},
		async (question, entryId) => {
			asks.push({ question, entryId });
			return undefined;
		},
	);

	pager.handleInput("a");
	for (const char of "why") pager.handleInput(char);
	pager.handleInput("\r");
	expect(asks).toEqual([{ question: "why", entryId: "e1" }]);
});

test("asking from an older page moves the leaf there so /utree nests the question under that answer", async () => {
	const { pi, sent, order } = fakePi();
	latestOutputPager(pi as unknown as ExtensionAPI);

	const navigations: Array<{ id: string; options: unknown }> = [];
	const ctx = {
		model: { id: "m" },
		isIdle: () => true,
		sessionManager: { getLeafId: () => "tip" },
		navigateTree: async (id: string, options: unknown) => {
			navigations.push({ id, options });
			order.push(`navigate:${id}`);
			return { cancelled: false };
		},
	};

	expect(await askAgent!("why?", "older-answer", ctx as never)).toBeUndefined();
	expect(navigations).toEqual([{ id: "older-answer", options: { summarize: false } }]);
	expect(order).toEqual(["navigate:older-answer", "send:why?"]); // navigate first, then send
	expect(sent).toEqual([{ text: "why?", options: undefined }]);

	// The newest answer is already the tip: no navigation, the question just appends.
	navigations.length = 0;
	await askAgent!("again", "tip", ctx as never);
	expect(navigations).toEqual([]);
	expect(sent[1]).toEqual({ text: "again", options: undefined });

	// A turn still running cannot navigate: queued at the tip, and said so.
	expect(await askAgent!("busy", "older-answer", { ...ctx, isIdle: () => false } as never)).toContain("end of the branch");
	expect(navigations).toEqual([]);

	// A shortcut-opened pager has no navigateTree: the question still goes out.
	expect(await askAgent!("elsewhere", "older-answer", { ...ctx, navigateTree: undefined } as never)).toContain("end of the branch");
	expect(sent.map((entry) => entry.text)).toEqual(["why?", "again", "busy", "elsewhere"]);

	// A navigation that fails, or that a handler vetoes, must not swallow the question.
	expect(await askAgent!("still here", "gone", { ...ctx, navigateTree: async () => Promise.reject(new Error("boom")) } as never)).toContain("end of the branch");
	expect(await askAgent!("vetoed", "gone", { ...ctx, navigateTree: async () => ({ cancelled: true }) } as never)).toContain("end of the branch");
	expect(sent.map((entry) => entry.text)).toEqual(["why?", "again", "busy", "elsewhere", "still here", "vetoed"]);
});

test("the terminal sequences the pager binds actually decode", () => {
	expect(matchesKey(" ", Key.space)).toBe(true);
	expect(matchesKey("\x1b[6~", Key.pageDown)).toBe(true);
	expect(matchesKey("\x1b[5~", Key.pageUp)).toBe(true);
	expect(matchesKey("\x1b[6$", Key.shift("pageDown"))).toBe(true);
	expect(matchesKey("\x1b[5$", Key.shift("pageUp"))).toBe(true);
	expect(matchesKey("\x1b[6^", Key.ctrl("pageDown"))).toBe(true);
	expect(matchesKey("\x1b[5^", Key.ctrl("pageUp"))).toBe(true);
	expect(matchesKey("\x06", Key.ctrl("f"))).toBe(true);
	expect(matchesKey("\x02", Key.ctrl("b"))).toBe(true);
	expect(matchesKey("\x15", Key.ctrl("u"))).toBe(true);
	expect(matchesKey("\x04", Key.ctrl("d"))).toBe(true);
});

function pagerCtx(session: ReturnType<typeof branchedSession>, capture: (component: { render(width: number): string[] } | undefined) => void) {
	return {
		mode: "tui",
		cwd: "/tmp",
		isIdle: () => true,
		sessionManager: { getSessionFile: () => "/tmp/s.jsonl", getBranch: session.getBranch, getTree: session.getTree },
		ui: {
			notify: () => {},
			custom: async (factory: (...args: unknown[]) => unknown) => {
				capture(
					factory(
						{ terminal: { rows: 20 }, requestRender: () => {} },
						{ fg: (_style: string, value: string) => value, bg: (_style: string, value: string) => value },
						{},
						() => {},
					) as { render(width: number): string[] },
				);
				return undefined;
			},
		},
	};
}

test("wiring: /latest-output opens the leaf page instead of appending a duplicate", async () => {
	const { pi, events, commands } = fakePi();
	latestOutputPager(pi as unknown as ExtensionAPI);

	let component: { render(width: number): string[] } | undefined;
	const ctx = pagerCtx(branchedSession("a2b"), (opened) => (component = opened));
	await events.get("agent_end")!({ messages: [{ role: "assistant", content: "answer two B" }] }, ctx);
	await commands.get("latest-output")!("", ctx);

	const lines = component!.render(120);
	expect(lines[1]).toContain("[3/3]"); // the leaf page, not a fourth page
	expect(lines.join("\n")).toContain("answer two B");
});

test("wiring: /latest-output appends an answer the session has not recorded yet", async () => {
	const { pi, events, commands } = fakePi();
	latestOutputPager(pi as unknown as ExtensionAPI);

	let component: { render(width: number): string[] } | undefined;
	const ctx = pagerCtx(branchedSession("a2b"), (opened) => (component = opened));
	await events.get("agent_end")!({ messages: [{ role: "assistant", content: "brand new answer" }] }, ctx);
	await commands.get("latest-output")!("", ctx);

	const lines = component!.render(120);
	expect(lines[1]).toContain("[4/4]");
	expect(lines.join("\n")).toContain("brand new answer");
});

test("wiring: /latest-output reuses an existing page even when the leaf is elsewhere", async () => {
	const { pi, events, commands } = fakePi();
	latestOutputPager(pi as unknown as ExtensionAPI);

	// Tree navigation left the user on a1 while the latest output is the abandoned
	// branch's answer: it is already page 3, so nothing new is appended.
	let component: { render(width: number): string[] } | undefined;
	const ctx = pagerCtx(branchedSession("a1"), (opened) => (component = opened));
	await events.get("agent_end")!({ messages: [{ role: "assistant", content: "answer two B" }] }, ctx);
	await commands.get("latest-output")!("", ctx);

	const lines = component!.render(120);
	expect(lines[1]).toContain("[3/3]");
	expect(lines.join("\n")).not.toContain("Latest assistant output");
});

test("wiring: /latest-output --leaf appends an unrecorded answer without jumping to it", async () => {
	const { pi, events, commands } = fakePi();
	latestOutputPager(pi as unknown as ExtensionAPI);

	let component: { render(width: number): string[] } | undefined;
	const ctx = pagerCtx(branchedSession("a1"), (opened) => (component = opened));
	await events.get("agent_end")!({ messages: [{ role: "assistant", content: "brand new answer" }] }, ctx);
	await commands.get("latest-output")!("--leaf", ctx);

	const lines = component!.render(120);
	expect(lines[1]).toContain("[1/4]"); // still on the leaf page; the new answer is last
	expect(lines.join("\n")).not.toContain("brand new answer");
});

test("wiring: /history-current-session opens the picker on the leaf row", async () => {
	const { pi, commands } = fakePi();
	latestOutputPager(pi as unknown as ExtensionAPI);

	let component: { render(width: number): string[] } | undefined;
	// Leaf is the third page, so a picker stuck on row 1 would show "> 01.".
	await commands.get("history-current-session")!("", pagerCtx(branchedSession("a2b"), (opened) => (component = opened)));

	const lines = component!.render(120).join("\n");
	expect(lines).toContain("> 03. question three");
	expect(lines).not.toContain("> 01. question one");
});

test("wiring: the auto-opened pager does not hold the turn boundary", async () => {
	const { pi, events } = fakePi();
	latestOutputPager(pi as unknown as ExtensionAPI);

	// An overlay that stays open is exactly the case that used to keep the run
	// active, so a question typed inside it was queued until the user quit.
	let closeOverlay: (() => void) | undefined;
	const ctx = {
		mode: "tui",
		cwd: "/tmp",
		isIdle: () => false,
		sessionManager: { getSessionFile: () => "/tmp/s.jsonl", getBranch: () => [], getTree: () => [] },
		ui: {
			notify: () => {},
			custom: () => new Promise<void>((resolve) => (closeOverlay = resolve)),
		},
	};

	const agentEnd = events.get("agent_end") as (event: unknown, ctx: unknown) => Promise<unknown>;
	const outcome = await Promise.race([
		agentEnd({ messages: [{ role: "assistant", content: "x".repeat(1300) }] }, ctx).then(() => "returned"),
		new Promise<string>((resolve) => setTimeout(() => resolve("blocked"), 50)),
	]);
	expect(outcome).toBe("returned");
	closeOverlay?.();
	await new Promise((resolve) => setTimeout(resolve, 0));
});
