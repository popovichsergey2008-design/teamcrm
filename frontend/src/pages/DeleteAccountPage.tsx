import { useEffect } from 'react';
import '../components/legal/legal.css';
import { Logo } from '../components/Logo';

/** Публичная страница `/delete-account` (#5663 п. 6): её адрес указывают в магазинах приложений. */
export function DeleteAccountPage() {
  useEffect(() => {
    const prev = document.title;
    document.title = 'Удаление аккаунта · QEVO';
    return () => { document.title = prev; };
  }, []);
  return (
    <div className="legal-page">
      <div className="legal-wrap">
        <header className="legal-top">
          <a className="legal-brand" href="/" aria-label="QEVO — на главную"><Logo size={28} /><span>QEVO</span></a>
        </header>
        <main className="legal-card">
          <h1>Удаление аккаунта QEVO</h1>
          <h2 className="legal-h">Как удалить</h2>
          <ol className="legal-list">
            <li>Войдите в QEVO — в приложении или в браузере.</li>
            <li>Откройте «Профиль» → «Безопасность» и нажмите «Удалить аккаунт» внизу страницы.</li>
            <li>Введите пароль. Вы сразу выйдете на всех устройствах.</li>
          </ol>
          <p className="legal-p"><a className="ui-btn ui-btn-primary ui-btn-md" href="/profile/security">Войти и удалить аккаунт</a></p>
          <h2 className="legal-h">Что удаляется</h2>
          <ul className="legal-list">
            <li>почта, пароль, имя, телефон, день рождения и фото;</li>
            <li>привязки Telegram, Google, почты и календаря;</li>
            <li>устройства, сеансы входа и ваши уведомления;</li>
            <li>данные пространства, если вы в нём одни.</li>
          </ul>
          <h2 className="legal-h">Что остаётся</h2>
          <p className="legal-p">Задачи, файлы и сообщения в пространстве компании принадлежат компании. Они остаются у неё без вашего имени — с подписью «Удалённый сотрудник».</p>
          <h2 className="legal-h">Когда</h2>
          <p className="legal-p">Через 14 дней после запроса. Если войти раньше, удаление отменится.</p>
          <h2 className="legal-h">Не получается войти</h2>
          <p className="legal-p">Восстановите пароль на странице входа: «Забыли пароль?». Письмо придёт на почту аккаунта.</p>
        </main>
      </div>
    </div>
  );
}
