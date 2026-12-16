import { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon';
import { Logo } from '../components/Logo';
import { ApiError } from '../lib/api';
import { authApi } from '../lib/auth-api';
import { useAuth } from '../state/auth';

/** Подтверждение почты по ссылке из письма (/?verify=<token>). Ссылка одноразовая. */
export function VerifyEmailPage({ token }: { token: string }) {
  const [state, setState] = useState<{ done?: string; error?: string; again?: boolean }>({});
  const once = useRef(false);
  const { applySession } = useAuth();

  useEffect(() => {
    if (once.current) return; // StrictMode зовёт эффект дважды — ссылка сгорела бы на первом
    once.current = true;
    authApi.verifyEmail(token)
      .then((r) => {
        // #5292: ссылка из письма сразу впускает — без второго ввода пароля, часто на другом устройстве
        if (r.session) {
          applySession(r.session);
          window.history.replaceState(null, '', '/');
          window.setTimeout(() => window.location.assign('/'), 600);
        }
        setState({ done: r.email, again: !r.session });
      })
      .catch((e) => setState({ error: e instanceof ApiError ? e.message : 'Ссылка недействительна' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ссылка одноразовая: эффект один раз на токен
  }, [token]);

  return (
    <div className="center-screen">
      <div className="card auth-card">
        <div className="auth-logo">
          <Logo size={88} />
          <span className="logo-word">QEVO</span>
        </div>
        <p className="dim auth-sub">Подтверждение почты</p>
        {state.done ? (
          <div className="pnl-good" style={{ marginBottom: 14 }}>
            <Icon name="check-circle" size={15} /> Почта {state.done} подтверждена.{state.again ? ' Войдите с этой почтой и паролем.' : ' Открываем QEVO…'}
          </div>
        ) : state.error ? (
          <div className="error-text">{state.error}</div>
        ) : (
          <div className="spinner" />
        )}
        <a className="ui-btn ui-btn-primary ui-btn-md auth-submit" href="/">Открыть QEVO</a>
      </div>
    </div>
  );
}
