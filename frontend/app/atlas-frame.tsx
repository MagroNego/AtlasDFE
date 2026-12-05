"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { MinhaConta } from "./minha-conta";
import { NotificacoesDownload } from "./notificacoes-download";
import { FilaDownloadProvider } from "./fila-download";
import yorozuLight from "./identidade/yorozu-light.webp";
import yorozuDark from "./identidade/yorozu-dark.webp";

type Session = { autenticado: boolean; administrador: boolean; podeExportar?: boolean; cadastroHabilitado?: boolean; token: string };
type SessionContext = { session: Session; refreshSession: () => Promise<void> };
const AtlasSession = createContext<SessionContext | null>(null);
const themeKey = "nfe-theme";
const logoutKey = "atlas-sessao-encerrada";

export function useAtlasSession() {
  const context = useContext(AtlasSession);
  if (!context) throw new Error("Sessão do Atlas indisponível.");
  return context;
}

const themes = [
  ["light", "Claro"], ["dark", "Escuro"], ["catppuccin", "Catppuccin"], ["tokyo", "Tokyo Night"],
] as const;

function setTheme(theme: string) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem(themeKey, theme); } catch { /* The theme still applies to this page. */ }
}

const marcas = [["light", "claro"], ["dark", "escuro"], ["catppuccin", "catppuccin"], ["tokyo", "tokyo-night"]] as const;

function MarcaAtlas() {
  return <span className="simbolo-atlas" aria-hidden="true">
    {marcas.map(([tema, variante]) => <img key={tema} data-marca-tema={tema}
      src={`/marca-atlas/${variante}.svg`} alt="" width={38} height={38} />)}
  </span>;
}

const sections = [
  { path: "/", label: "Consulta" },
  { path: "/emissao", label: "Emissão" },
  { path: "/recebimento", label: "Recebimento", exportOnly: true },
  { path: "/status", label: "Status SEFAZ" },
  { path: "/downloads", label: "Downloads", exportOnly: true },
  { path: "/aging", label: "Aging List", exportOnly: true },
  { path: "/admin", label: "Administração", admin: true },
];

const adminSections = [
  { path: "/admin/sefaz", label: "Controles SEFAZ" },
  { path: "/admin", label: "Fila NSU" },
  { path: "/admin/situacao", label: "Situação manual" },
  { path: "/admin/contas", label: "Contas e auditoria" },
  { path: "/admin/importacoes", label: "Importações XML" },
  { path: "/admin/migracao", label: "Migração do banco" },
];

export default function AtlasFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [session, setSession] = useState<Session>();
  const [sessionError, setSessionError] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [requested, setRequested] = useState(false);
  const [contaAberta, setContaAberta] = useState(false);
  const [menuAberto, setMenuAberto] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const principal = useRef<HTMLElement>(null);
  const conteudo = useRef<HTMLDivElement>(null);
  const sessionRequest = useRef<AbortController>(null);
  const telaAnterior = useRef(pathname);
  const exportPage = sections.some(section => section.exportOnly && section.path === pathname)
    || pathname === "/emissao/receptor-xml";
  const adminPage = pathname === "/admin" || pathname.startsWith("/admin/");

  const checkSession = useCallback(async (background = false) => {
    if (background && sessionRequest.current) return;
    sessionRequest.current?.abort();
    const request = new AbortController();
    sessionRequest.current = request;
    try {
      const response = await fetch("/api/sessao", { cache: "no-store", signal: request.signal });
      if (!response.ok) throw new Error();
      const next = await response.json() as Session;
      if (request.signal.aborted) return;
      setSession(next);
      setSessionError(false);
      if (!next.autenticado) {
        setContaAberta(false);
        setMenuAberto(false);
      }
    } catch {
      if (request.signal.aborted || background) return;
      setSession(undefined);
      setSessionError(true);
    } finally {
      if (sessionRequest.current === request) sessionRequest.current = null;
    }
  }, []);

  const refreshSession = useCallback(() => checkSession(), [checkSession]);

  useEffect(() => {
    void refreshSession();
    const onFocus = () => void checkSession(true);
    const onRestore = (event: PageTransitionEvent) => { if (event.persisted) void refreshSession(); };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== logoutKey || !event.newValue) return;
      setSession(undefined);
      setContaAberta(false);
      setMenuAberto(false);
      void refreshSession();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("pageshow", onRestore);
    window.addEventListener("storage", onStorage);
    return () => {
      sessionRequest.current?.abort();
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pageshow", onRestore);
      window.removeEventListener("storage", onStorage);
    };
  }, [checkSession, refreshSession]);

  useLayoutEffect(() => {
    if (telaAnterior.current === pathname) return;
    telaAnterior.current = pathname;
    setMenuAberto(false);
    principal.current?.focus({ preventScroll: true });
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const animation = conteudo.current?.animate?.(
      [{ opacity: 0.7, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }],
      { duration: 165, easing: "ease-out" },
    );
    return () => animation?.cancel();
  }, [pathname]);

  function fecharMenu() {
    setMenuAberto(false);
    menuButton.current?.focus();
  }

  async function authenticate(action: "login" | "logout", form?: FormData) {
    if (!session || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-TOKEN": session.token },
        body: form && JSON.stringify({ email: form.get("email"), senha: form.get("senha") }),
      });
      if (response.status === 401 && action === "logout") {
        await refreshSession();
        return;
      }
      if (!response.ok) {
        setError(response.status === 429 ? "Aguarde um minuto para tentar de novo." :
          response.status === 401 ? "E-mail ou senha inválidos." : "Não foi possível atualizar a sessão.");
        return;
      }
      if (action === "logout") {
        setSession(undefined);
        setContaAberta(false);
        setMenuAberto(false);
        try { localStorage.setItem(logoutKey, String(Date.now())); } catch { /* Other tabs revalidate on focus. */ }
        router.replace("/");
      }
      await refreshSession();
    } catch {
      setError("A sessão do Atlas está indisponível.");
    } finally {
      setBusy(false);
    }
  }

  function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void authenticate("login", new FormData(event.currentTarget));
  }

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!session || busy) return;
    setBusy(true);
    setError("");
    try {
      const form = event.currentTarget;
      const response = await fetch("/api/cadastro", {
        method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-TOKEN": session.token },
        body: JSON.stringify(Object.fromEntries(new FormData(form))),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.erro ?? "Não foi possível solicitar a conta.");
      }
      form.reset();
      setRequested(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Não foi possível solicitar a conta.");
    } finally { setBusy(false); }
  }

  return <FilaDownloadProvider token={session?.autenticado && session.podeExportar !== false ? session.token : undefined}
    paginaAtiva={pathname === "/downloads"} refreshSession={refreshSession}>
    <a href="#conteudo" className="pular">Ir para o conteúdo</a>
    <header className="topbar" data-autenticado={session?.autenticado === true}>
      <Link href="/" className="marca" aria-label="Atlas DFE · Consulta">
        <span className="marca-atlas"><MarcaAtlas /><strong>Atlas DFE</strong></span>
        <span className="marca-divisor">
          <img className="logo-empresa tema-claro" src={yorozuLight.src} alt="Yorozu" width={67} height={18} />
          <img className="logo-empresa tema-escuro" src={yorozuDark.src} alt="Yorozu" width={67} height={18} />
        </span>
      </Link>
      <div className="conta">
        <details className="menu-temas" onKeyDown={event => {
          if (event.key === "Escape") {
            event.currentTarget.open = false;
            event.currentTarget.querySelector("summary")?.focus();
          }
        }}>
          <summary className="tema-toggle controle-icone" aria-label="Escolher tema" title="Escolher tema">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <circle cx="12" cy="12" r="8" /><path d="M12 4a8 8 0 0 1 0 16Z" fill="currentColor" stroke="none" />
            </svg>
          </summary>
          <div className="opcoes-tema">{themes.map(([value, name]) => <button key={value} type="button" className="secundario"
            onClick={event => {
              setTheme(value);
              const menu = event.currentTarget.closest("details");
              if (menu) { menu.open = false; menu.querySelector("summary")?.focus(); }
            }}><span className="amostra-tema" data-swatch={value} aria-hidden="true" />{name}</button>)}</div>
        </details>
        {session?.autenticado && session.podeExportar !== false && <NotificacoesDownload />}
        {session?.autenticado && <button type="button" className="secundario controle-icone" title="Minha conta"
          aria-label="Minha conta" aria-haspopup="dialog" onClick={() => setContaAberta(true)}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <circle cx="12" cy="8" r="3.3" /><path d="M4.5 20v-1.2a7.5 5.4 0 0 1 15 0V20" />
          </svg>
        </button>}
        {session?.autenticado && <button type="button" className="secundario" disabled={busy} onClick={() => void authenticate("logout")}>Sair</button>}
        {session?.autenticado && <button ref={menuButton} type="button" className="secundario controle-icone menu-app-toggle"
          aria-label={menuAberto ? "Fechar navegação" : "Abrir navegação"} aria-expanded={menuAberto} aria-controls="navegacao-atlas"
          onClick={() => setMenuAberto(open => !open)}
          onKeyDown={event => { if (event.key === "Escape" && menuAberto) fecharMenu(); }}>
          <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.7" aria-hidden="true">
            <path d={menuAberto ? "m6 6 12 12M18 6 6 18" : "M4 6h16M4 12h16M4 18h16"} />
          </svg>
        </button>}
      </div>
    </header>
    <div className={session?.autenticado ? "app-layout" : undefined}>
      {session?.autenticado && <aside className="app-sidebar" id="navegacao-atlas" data-aberto={menuAberto}
        onKeyDown={event => {
          if (event.key === "Escape" && menuAberto) { event.stopPropagation(); fecharMenu(); }
        }}>
        <nav aria-label="Navegação principal">
          {sections.filter(section => (!section.admin || session.administrador) && (!section.exportOnly || session.podeExportar !== false)).map(section => (
            <Link key={section.path} href={section.path} aria-current={(section.admin && adminPage) || (section.path === "/emissao" && pathname.startsWith("/emissao/")) ? "location" : pathname === section.path ? "page" : undefined}
              onClick={() => { if (menuAberto && pathname === section.path) fecharMenu(); else setMenuAberto(false); }}>
              {section.label}
            </Link>
          ))}
        </nav>
        {session.administrador && adminPage && <nav className="app-sidebar-admin" aria-label="Administração">
          {adminSections.map(section => <Link key={section.path} href={section.path}
            aria-current={pathname === section.path ? "page" : undefined} onClick={() => setMenuAberto(false)}>{section.label}</Link>)}
        </nav>}
      </aside>}
      <main id="conteudo" ref={principal} className={session?.autenticado === false ? "acesso-main" : undefined} tabIndex={-1}>
        {error && <p role="alert" className="erro">{error}</p>}
        {sessionError && <section className="painel login">
          <h1>Sessão indisponível</h1>
          <p role="alert">Não foi possível carregar a sessão do Atlas.</p>
          <button onClick={() => void refreshSession()}>Tentar novamente</button>
        </section>}
        {!session && !sessionError && <p className="mensagem" role="status">Carregando sessão…</p>}
        {session?.autenticado === false && <section className="painel login login-atlas">
          <div className="login-marca"><MarcaAtlas /></div>
          <h1>Entrar no Atlas</h1>
          <form onSubmit={login}>
            <label>E-mail ou usuário<input name="email" type="text" autoComplete="username" maxLength={254} required /></label>
            <label>Senha<input name="senha" type="password" autoComplete="current-password" required /></label>
            <button disabled={busy}>{busy ? "Entrando…" : "Entrar"}</button>
          </form>
          {session.cadastroHabilitado && <details className="resultado">
            <summary>Solicitar conta</summary>
            <form onSubmit={register}>
              <label>E-mail para cadastro<input name="email" type="email" autoComplete="email" maxLength={254} required /></label>
              <label>Usuário (opcional)<input name="usuario" maxLength={60} /></label>
              <label>Senha para cadastro<input name="senha" type="password" minLength={12} maxLength={128} autoComplete="new-password" required /></label>
              <button disabled={busy}>Enviar pedido</button>
            </form>
            {requested && <p role="status">Conta solicitada. Aguarde liberação do administrador.</p>}
          </details>}
        </section>}
        {session?.autenticado && <div className="conteudo-tela" ref={conteudo}>
          {(adminPage && !session.administrador || exportPage && session.podeExportar === false)
            ? <section className="painel">
                <h1>Acesso restrito</h1>
                <p>Seu perfil não tem acesso a esta área.</p>
                <Link className="acao" href="/">Voltar à Consulta</Link>
              </section>
            : <AtlasSession.Provider value={{ session, refreshSession }}>{children}</AtlasSession.Provider>}
        </div>}
        {session?.autenticado && (contaAberta || pathname === "/perfil") &&
          <MinhaConta token={session.token} refreshSession={refreshSession} onClose={() => {
            setContaAberta(false);
            if (pathname === "/perfil") router.replace("/");
          }} />}
      </main>
    </div>
  </FilaDownloadProvider>;
}
