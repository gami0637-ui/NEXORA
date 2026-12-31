(() => {
  const $ = (s) => document.querySelector(s);
  const all = (s) => [...document.querySelectorAll(s)];
  let me = null;
  let avatarData = null;

  async function call(path, method, data) {
    const response = await fetch(path, {
      method: method || "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: data === undefined ? {} : { "Content-Type": "application/json" },
      body: data === undefined ? undefined : JSON.stringify(data)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Ошибка запроса");
    return result;
  }
  function note(selector, value, bad) {
    const el = $(selector);
    if (!el) return;
    el.textContent = value || "";
    el.classList.toggle("is-error", !!bad);
    el.classList.toggle("is-success", !!value && !bad);
  }
  function roleLabel(role) {
    return ({ creator:"Создатель", admin:"Администратор", moderator:"Модератор", user:"Пользователь" })[role] || "Пользователь";
  }
  function initialAvatar(name) {
    const letter = (name || "N").slice(0,1).toUpperCase().replace(/[<>&]/g,"");
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128" rx="64" fill="#7017b7"/><text x="64" y="84" text-anchor="middle" font-size="68" fill="white" font-family="Arial">' + letter + '</text></svg>';
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }
  function setUser(user) {
    me = user || null;
    all("[data-account-link]").forEach(link => {
      const label = link.querySelector("[data-account-link-label]");
      const symbol = link.querySelector("[data-account-symbol]");
      const avatar = link.querySelector("[data-header-avatar]");
      if (label) label.textContent = me ? me.username : "Аккаунты";
      if (symbol) symbol.hidden = !!me;
      if (avatar) {
        avatar.hidden = !me;
        if (me) avatar.src = me.avatarData || initialAvatar(me.username);
      }
      const ownerBadge = link.querySelector("[data-header-owner]");
      if (ownerBadge) ownerBadge.hidden = !me || me.role !== "creator";
      link.setAttribute("aria-label", me ? "Аккаунт " + me.username : "Аккаунты");
      link.classList.toggle("is-authenticated", !!me);
    });
    const auth = $("[data-auth-panel]");
    const profile = $("[data-profile-panel]");
    if (auth) auth.hidden = !!me;
    if (profile) profile.hidden = !me;
    if (!me) {
      if ($("[data-admin-panel]")) $("[data-admin-panel]").hidden = true;
      if ($("[data-review-form]")) $("[data-review-form]").hidden = true;
      if ($("[data-review-signin]")) $("[data-review-signin]").hidden = false;
      return;
    }
    if ($("[data-current-username]")) $("[data-current-username]").textContent = me.username;
    if ($("[data-email-status]")) $("[data-email-status]").textContent = me.emailVerified ? "Подтверждена: " + me.email : (me.email ? "Не подтверждена: " + me.email : "Почта не привязана.");
    if ($("[data-email-form] input[name=email]")) $("[data-email-form] input[name=email]").value = me.email || "";
    if ($("[data-profile-username]")) $("[data-profile-username]").value = me.username;
    if ($("[data-current-role]")) $("[data-current-role]").textContent = roleLabel(me.role);
    if ($("[data-owner-badge]")) $("[data-owner-badge]").hidden = me.role !== "creator";
    if ($("[data-current-avatar]")) {
      avatarData = me.avatarData || null;
      $("[data-current-avatar]").src = avatarData || initialAvatar(me.username);
    }
    if ($("[data-review-form]")) $("[data-review-form]").hidden = false;
    if ($("[data-review-signin]")) $("[data-review-signin]").hidden = true;
    const staff = ["creator","admin","moderator"].includes(me.role);
    if ($("[data-admin-panel]")) $("[data-admin-panel]").hidden = !staff;
    if ($("[data-role-tools]")) $("[data-role-tools]").hidden = me.role !== "creator";
    if ($("[data-version-tools]")) $("[data-version-tools]").hidden = !["creator","admin"].includes(me.role);
    if ($("[data-version-label]")) $("[data-version-label]").textContent = "Роль: " + roleLabel(me.role);
    if (staff) loadModeration();
  }
  function addText(parent, tag, className, value) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    el.textContent = value || "";
    parent.append(el);
    return el;
  }
  function addOwnerBadge(parent, role) {
    if (role !== "creator") return;
    const badge = document.createElement("span");
    badge.className = "nx-owner-badge";
    badge.textContent = "Owner";
    parent.append(badge);
  }
  async function loadReviews() {
    const list = $("[data-reviews-list]");
    if (!list) return;
    try {
      const data = await call("/api/reviews");
      list.replaceChildren();
      if (!data.reviews.length) addText(list,"p","nx-muted-note","Пока опубликованных отзывов нет.");
      data.reviews.forEach(review => {
        const card = document.createElement("article");
        card.className = "nx-review-card";
        const head = document.createElement("div");
        head.className = "nx-review-head";
        const img = document.createElement("img");
        img.className = "nx-review-avatar";
        img.alt = "";
        img.src = review.avatar_data || initialAvatar(review.username);
        head.append(img);
        addText(head,"strong","",review.username);
        addOwnerBadge(head, review.role);
        addText(head,"span","nx-review-rating","★".repeat(Number(review.rating)));
        card.append(head);
        addText(card,"p","",review.body);
        addText(card,"small","",new Date(review.created_at).toLocaleDateString("ru-RU"));
        list.append(card);
      });
    } catch (e) { list.textContent = e.message; }
  }
  async function loadModeration() {
    const list = $("[data-moderation-list]");
    if (!list) return;
    try {
      const data = await call("/api/admin/reviews");
      list.replaceChildren();
      if (!data.reviews.length) addText(list,"p","nx-muted-note","Отзывов пока нет.");
      data.reviews.forEach(review => {
        const card = document.createElement("article");
        card.className = "nx-moderation-item";
        const heading = document.createElement("div");
        heading.className = "nx-moderation-title";
        addText(heading,"strong","",review.username + " · " + "★".repeat(Number(review.rating)));
        addOwnerBadge(heading, review.role);
        addText(heading,"span","nx-status",({pending:"На проверке",approved:"Опубликован",rejected:"Отклонён"})[review.status]);
        card.append(heading);
        addText(card,"p","",review.body);
        const actions = document.createElement("div");
        actions.className = "nx-moderation-actions";
        const makeAction = (label, status) => {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "nx-small-button";
          button.textContent = label;
          button.addEventListener("click", async () => {
            button.disabled = true;
            try {
              if (status === "delete") await call("/api/admin/reviews/" + review.id,"DELETE");
              else await call("/api/admin/reviews/" + review.id,"PATCH",{status});
              await loadModeration();
              await loadReviews();
            } catch (e) { alert(e.message); button.disabled = false; }
          });
          actions.append(button);
        };
        if (review.status !== "approved") makeAction("Одобрить","approved");
        if (review.status !== "rejected") makeAction("Отклонить","rejected");
        makeAction("Удалить","delete");
        card.append(actions);
        list.append(card);
      });
    } catch (e) { list.textContent = e.message; }
  }

  all("[data-auth-mode]").forEach(button => button.addEventListener("click", () => {
    all("[data-auth-mode]").forEach(b => b.classList.toggle("active", b === button));
    if ($("[data-login-form]")) $("[data-login-form]").hidden = button.dataset.authMode !== "login";
    if ($("[data-register-form]")) $("[data-register-form]").hidden = button.dataset.authMode !== "register";
    note("[data-auth-message]","");
  }));

  const register = $("[data-register-form]");
  if (register) register.addEventListener("submit", async event => {
    event.preventDefault();
    const form = new FormData(register);
    try {
      const data = await call("/api/auth/register","POST",{username:form.get("username"),password:form.get("password")});
      setUser(data.user); register.reset();
      note("[data-profile-message]",data.user.role === "creator" ? "Добро пожаловать! Это первый аккаунт NEXORA — у тебя права Owner." : "Аккаунт создан. Добро пожаловать!");
    } catch (e) { note("[data-auth-message]",e.message,true); }
  });
  const login = $("[data-login-form]");
  if (login) login.addEventListener("submit", async event => {
    event.preventDefault();
    const form = new FormData(login);
    try {
      const data = await call("/api/auth/login","POST",{username:form.get("username"),password:form.get("password")});
      setUser(data.user); login.reset();
      if (data.user.role === "creator") note("[data-profile-message]","Добро пожаловать обратно, Owner NEXORA!");
    } catch (e) { note("[data-auth-message]",e.message,true); }
  });
  if ($("[data-logout]")) $("[data-logout]").addEventListener("click", async () => {
    try { await call("/api/auth/logout","POST",{}); setUser(null); }
    catch (e) { alert(e.message); }
  });

  if ($("[data-avatar-input]")) $("[data-avatar-input]").addEventListener("change", event => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    if (!file.type.startsWith("image/") || file.size > 5*1024*1024) {
      note("[data-profile-message]","Выбери изображение размером до 5 МБ.",true); return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const image = new Image();
      image.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = 256; canvas.height = 256;
        const size = Math.min(image.width,image.height);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image,(image.width-size)/2,(image.height-size)/2,size,size,0,0,256,256);
        avatarData = canvas.toDataURL("image/jpeg",0.78);
        if ($("[data-current-avatar]")) $("[data-current-avatar]").src = avatarData;
        note("[data-profile-message]","Аватар готов к сохранению.");
      };
      image.onerror = () => note("[data-profile-message]","Не удалось открыть изображение.",true);
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });

  const profile = $("[data-profile-form]");
  if (profile) profile.addEventListener("submit", async event => {
    event.preventDefault();
    try {
      const data = await call("/api/account/profile","PATCH",{username:$("[data-profile-username]").value,avatarData});
      setUser(data.user); note("[data-profile-message]","Профиль сохранён.");
    } catch (e) { note("[data-profile-message]",e.message,true); }
  });
  const password = $("[data-password-form]");
  if (password) password.addEventListener("submit", async event => {
    event.preventDefault();
    const form = new FormData(password);
    try {
      await call("/api/account/password","PUT",{currentPassword:form.get("currentPassword"),newPassword:form.get("newPassword")});
      password.reset(); note("[data-password-message]","Пароль изменён.");
    } catch (e) { note("[data-password-message]",e.message,true); }
  });
  const emailForm = $("[data-email-form]");
  if (emailForm) emailForm.addEventListener("submit", async event => {
    event.preventDefault();
    const email = new FormData(emailForm).get("email");
    try {
      await call("/api/account/email/request","POST",{email});
      note("[data-email-message]","Код отправлен. Введи его ниже.");
    } catch (e) { note("[data-email-message]",e.message,true); }
  });
  if ($("[data-email-verify]")) $("[data-email-verify]").addEventListener("click", async () => {
    const form = new FormData(emailForm);
    try {
      const data = await call("/api/account/email/verify","POST",{email:form.get("email"),code:form.get("code")});
      setUser(data.user); note("[data-email-message]","Почта подтверждена!");
    } catch (e) { note("[data-email-message]",e.message,true); }
  });
  const resetRequest = $("[data-reset-request-form]");
  if (resetRequest) resetRequest.addEventListener("submit", async event => {
    event.preventDefault();
    try {
      const email = new FormData(resetRequest).get("email");
      await call("/api/auth/password-reset/request","POST",{email});
      note("[data-reset-request-message]","Если почта подтверждена и доступна в тестовом Resend, код отправлен.");
      const confirm = $("[data-reset-confirm-form]");
      if (confirm) confirm.dataset.email = email;
    } catch (e) { note("[data-reset-request-message]",e.message,true); }
  });
  const resetConfirm = $("[data-reset-confirm-form]");
  if (resetConfirm) resetConfirm.addEventListener("submit", async event => {
    event.preventDefault();
    const form = new FormData(resetConfirm);
    const email = resetRequest ? new FormData(resetRequest).get("email") : "";
    try {
      const data = await call("/api/auth/password-reset/confirm","POST",{email,code:form.get("code"),newPassword:form.get("newPassword")});
      resetConfirm.reset(); note("[data-reset-confirm-message]",data.message);
    } catch (e) { note("[data-reset-confirm-message]",e.message,true); }
  });
  const roles = $("[data-role-form]");
  if (roles) roles.addEventListener("submit", async event => {
    event.preventDefault();
    const form = new FormData(roles);
    try {
      await call("/api/admin/roles","POST",{username:form.get("username"),role:form.get("role")});
      roles.reset(); note("[data-role-message]","Роль пользователя обновлена.");
    } catch (e) { note("[data-role-message]",e.message,true); }
  });
  const version = $("[data-version-form]");
  if (version) version.addEventListener("submit", async event => {
    event.preventDefault();
    try {
      const data = await call("/api/admin/version","PUT",{version:$("[data-version-input]").value,downloadUrl:$("[data-download-url]") ? $("[data-download-url]").value : ""});
      note("[data-version-message]","Версия обновлена: " + data.version);
      if ($("[data-public-version]")) $("[data-public-version]").textContent = data.version;
    } catch (e) { note("[data-version-message]",e.message,true); }
  });
  const reviewForm = $("[data-review-form]");
  if (reviewForm) reviewForm.addEventListener("submit", async event => {
    event.preventDefault();
    const form = new FormData(reviewForm);
    try {
      const data = await call("/api/reviews","POST",{rating:Number(form.get("rating")),body:form.get("body")});
      reviewForm.reset(); note("[data-review-message]",data.message || "Отзыв отправлен на проверку.");
    } catch (e) { note("[data-review-message]",e.message,true); }
  });

  call("/api/auth/me").then(data => setUser(data.user)).catch(() => setUser(null));
  call("/api/version").then(data => {
    if ($("[data-public-version]")) $("[data-public-version]").textContent = data.version;
    if ($("[data-version-input]")) $("[data-version-input]").placeholder = "Текущая версия: " + data.version;
    if ($("[data-download-url]") && data.downloadUrl) $("[data-download-url]").value = data.downloadUrl;
    if ($("[data-download-link]") && data.downloadUrl) { $("[data-download-link]").href = data.downloadUrl; $("[data-download-link]").hidden = false; }
    if ($("[data-backend-notice]")) $("[data-backend-notice]").hidden = true;
  }).catch(() => {
    if ($("[data-backend-notice]")) {
      $("[data-backend-notice]").hidden = false;
      $("[data-backend-notice]").textContent = "Система аккаунтов пока не подключена к базе Cloudflare D1. Формы появятся в рабочем режиме после настройки сервера по инструкции CLOUDFLARE_SETUP.md.";
    }
  });
  loadReviews();
})();