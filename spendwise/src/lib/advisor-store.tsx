"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { answerQuestion, type AdvisorContext } from "./advisor";

export type ChatMessage = { id: number; role: "user" | "advisor"; text: string };

type Store = {
  messages: ChatMessage[];
  typing: boolean;
  ask: (text: string) => void;
  clear: () => void;
};

const Ctx = createContext<Store | null>(null);

/**
 * One conversation shared by the Advisor page and the floating chat, kept while you move around the app.
 * It lives in memory only: nothing you ask is stored anywhere, and a refresh starts a new conversation.
 */
export function AdvisorProvider({ context, children }: { context: AdvisorContext; children: ReactNode }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [typing, setTyping] = useState(false);
  const nextId = useRef(1);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingRef = useRef(false);
  // Answer from the data as it is when the answer is produced, not when the question was typed.
  const ctxRef = useRef(context);
  ctxRef.current = context;

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const ask = useCallback((text: string) => {
    const question = text.trim().slice(0, 300);
    if (!question || typingRef.current) return;
    typingRef.current = true;
    setMessages((m) => [...m, { id: nextId.current++, role: "user", text: question }]);
    setTyping(true);
    timer.current = setTimeout(() => {
      setMessages((m) => [...m, { id: nextId.current++, role: "advisor", text: answerQuestion(question, ctxRef.current) }]);
      setTyping(false);
      typingRef.current = false;
    }, 500);
  }, []);

  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    typingRef.current = false;
    setTyping(false);
    setMessages([]);
  }, []);

  const value = useMemo(() => ({ messages, typing, ask, clear }), [messages, typing, ask, clear]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAdvisor(): Store {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useAdvisor must be used inside <AdvisorProvider>");
  return ctx;
}
