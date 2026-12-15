"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import dynamic from "next/dynamic";
import {
  parseQuickPostItSession,
  QUICK_POST_IT_SESSION_KEY,
  type QuickPostItSession,
} from "./quick-post-it-session";
import { useWorkspaceStorage } from "@/context/WorkspaceStorageContext";
import { workspaceScopedBrowserStorageKey } from "@/lib/workspace-owner-runtime";

const QuickCalculator = dynamic(() => import("./QuickCalculator").then((m) => m.QuickCalculator));
const QuickPostIt = dynamic(() => import("./QuickPostIt").then((m) => m.QuickPostIt));

interface QuickToolsContextValue {
  calculatorOpen: boolean;
  postItOpen: boolean;
  openCalculator: () => void;
  openPostIt: () => void;
}

const QuickToolsContext = createContext<QuickToolsContextValue | null>(null);

const EMPTY_POST_IT_SESSION: QuickPostItSession = {
  open: false,
  text: "",
};

type QuickToolId = "calculator" | "post-it";

export function QuickToolsProvider({ children }: { children: ReactNode }) {
  const workspace = useWorkspaceStorage();
  const postItStorageKey = workspaceScopedBrowserStorageKey(
    QUICK_POST_IT_SESSION_KEY,
    workspace.ownerScope,
  );
  const [calculatorOpen, setCalculatorOpen] = useState(false);
  const [activeTool, setActiveTool] = useState<QuickToolId | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [postItSession, setPostItSession] = useState<QuickPostItSession>(
    EMPTY_POST_IT_SESSION,
  );

  useEffect(() => {
    try {
      const restored = parseQuickPostItSession(
        window.sessionStorage.getItem(postItStorageKey),
      );
      if (restored) setPostItSession(restored);
    } catch {
      // The note still works in memory when browser session storage is unavailable.
    }
    setHydrated(true);
  }, [postItStorageKey]);

  useEffect(() => {
    if (!hydrated) return;

    try {
      if (!postItSession.open) {
        window.sessionStorage.removeItem(postItStorageKey);
        return;
      }

      window.sessionStorage.setItem(
        postItStorageKey,
        JSON.stringify(postItSession),
      );
    } catch {
      // Keep the in-memory note usable even if persistence is blocked.
    }
  }, [hydrated, postItSession, postItStorageKey]);

  const value = useMemo<QuickToolsContextValue>(
    () => ({
      calculatorOpen,
      postItOpen: postItSession.open,
      openCalculator: () => {
        setCalculatorOpen(true);
        setActiveTool("calculator");
      },
      openPostIt: () => {
        setPostItSession((current) => ({ ...current, open: true }));
        setActiveTool("post-it");
      },
    }),
    [calculatorOpen, postItSession.open],
  );

  function closePostIt() {
    setPostItSession(EMPTY_POST_IT_SESSION);
    setActiveTool((current) =>
      current === "post-it" && calculatorOpen ? "calculator" : null,
    );
  }

  function closeCalculator() {
    setCalculatorOpen(false);
    setActiveTool((current) =>
      current === "calculator" && postItSession.open ? "post-it" : null,
    );
  }

  return (
    <QuickToolsContext.Provider value={value}>
      {children}
      {calculatorOpen ? (
        <QuickCalculator
          isActive={activeTool === "calculator"}
          onActivate={() => setActiveTool("calculator")}
          onClose={closeCalculator}
        />
      ) : null}
      {hydrated && postItSession.open ? (
        <QuickPostIt
          isActive={activeTool === "post-it"}
          value={postItSession.text}
          onActivate={() => setActiveTool("post-it")}
          onChange={(text) =>
            setPostItSession((current) => ({ ...current, text }))
          }
          onClose={closePostIt}
        />
      ) : null}
    </QuickToolsContext.Provider>
  );
}

export function useQuickTools(): QuickToolsContextValue {
  const context = useContext(QuickToolsContext);
  if (!context) {
    throw new Error("useQuickTools must be used inside QuickToolsProvider");
  }
  return context;
}
