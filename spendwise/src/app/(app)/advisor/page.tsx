"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { SendIcon, SparkleIcon } from "@/components/app-icons";
import { SUGGESTIONS } from "@/lib/advisor";
import { useAdvisor } from "@/lib/advisor-store";
import { formatDate, toISODate } from "@/lib/format";

const MAX = 300;

export default function AdvisorPage() {
  const { messages, typing, ask, clear } = useAdvisor();
  const [draft, setDraft] = useState("");
  const [today, setToday] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Date is set after mount so server and client markup agree.
  useEffect(() => setToday(formatDate(toISODate(new Date()))), []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, typing]);

  function send(text: string) {
    if (!text.trim() || typing) return;
    ask(text);
    setDraft("");
    inputRef.current?.focus();
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    send(draft);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send(draft);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 pb-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Advisor</h1>
        <p className="mt-1 text-sm text-ink-500">Ask about your money. Get answers grounded in your records.</p>
      </div>

      <section className="rounded-2xl border border-ink-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]" aria-label="Financial advisor">
        <header className="flex items-center gap-3 border-b border-ink-100 px-4 py-3.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-accent-50 text-accent-600">
            <SparkleIcon className="h-[18px] w-[18px]" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-semibold leading-5 text-ink-900">Financial Advisor</h2>
            <p className="text-xs text-ink-500">Answers are based on your recorded data.</p>
          </div>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                clear();
                inputRef.current?.focus();
              }}
              className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-ink-600 hover:bg-ink-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-200"
            >
              Clear chat
            </button>
          )}
        </header>

        <div className="border-b border-ink-100 px-4 py-3">
          <p className="mb-2 text-xs font-medium text-ink-500">Try asking</p>
          <div className="flex flex-wrap gap-2">
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                disabled={typing}
                onClick={() => send(s)}
                className="rounded-full border border-accent-200 bg-accent-50 px-3 py-1.5 text-xs font-medium text-accent-800 transition hover:bg-accent-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-400 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {s}
              </button>
            ))}
          </div>
        </div>

        <div className="min-h-[280px] space-y-4 px-4 py-4" aria-live="polite" aria-label="Conversation">
          <p className="text-center text-xs text-ink-400">Today{today ? ` · ${today}` : ""}</p>

          {messages.length === 0 && !typing && (
            <p className="mx-auto max-w-sm py-8 text-center text-sm text-ink-500">
              Pick a question above or type your own. I only use the transactions, budgets and goals you have recorded.
            </p>
          )}

          {messages.map((m) => (
            <div key={m.id} className={m.role === "user" ? "ml-auto max-w-[90%] sm:max-w-[80%]" : "mr-auto max-w-[95%] sm:max-w-[85%]"}>
              <p className={`mb-1 text-xs font-medium ${m.role === "user" ? "text-right text-ink-500" : "text-accent-700"}`}>
                {m.role === "user" ? "You" : "SpendWise advisor"}
              </p>
              <p
                className={`whitespace-pre-line rounded-xl px-3.5 py-2.5 text-sm leading-6 ${
                  m.role === "user" ? "bg-accent-600 text-white" : "border border-ink-200 bg-ink-100/50 text-ink-900"
                }`}
              >
                {m.text}
              </p>
            </div>
          ))}

          {typing && (
            <div className="mr-auto" role="status" aria-label="Advisor is typing">
              <p className="mb-1 text-xs font-medium text-accent-700">SpendWise advisor</p>
              <span className="inline-flex gap-1 rounded-xl border border-ink-200 bg-ink-100/50 px-3.5 py-3.5">
                {[0, 150, 300].map((d) => (
                  <span key={d} className="h-1.5 w-1.5 animate-bounce rounded-full bg-ink-400" style={{ animationDelay: `${d}ms` }} />
                ))}
              </span>
            </div>
          )}
          <div ref={endRef} />
        </div>

        <form onSubmit={onSubmit} className="border-t border-ink-100 p-3">
          <div className="flex items-end gap-2">
            <textarea
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
              maxLength={MAX}
              rows={2}
              placeholder="Ask about your spending or goals…"
              aria-label="Ask the advisor"
              className="min-h-[52px] flex-1 resize-none rounded-xl border border-ink-200 px-3 py-2.5 text-sm outline-none transition placeholder:text-ink-400 focus:border-accent-500 focus:ring-4 focus:ring-accent-100"
            />
            <button
              type="submit"
              disabled={!draft.trim() || typing}
              className="flex h-11 shrink-0 items-center gap-2 rounded-xl bg-accent-600 px-4 text-sm font-medium text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:cursor-not-allowed disabled:bg-accent-200"
            >
              <SendIcon className="h-4 w-4" />
              <span>Send message</span>
            </button>
          </div>
          <p className="mt-2 text-xs text-ink-400">
            Enter to send, Shift+Enter for a new line.{draft.length > MAX - 50 && ` ${MAX - draft.length} characters left.`}
          </p>
        </form>
      </section>

      <p className="text-center text-xs text-ink-500">Personal insights, not financial advice. Check important decisions yourself.</p>
    </div>
  );
}
