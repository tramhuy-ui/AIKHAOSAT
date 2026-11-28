// Khung chung (thanh tren + thanh ben) + ham tien ich cho cac trang moi. Dung lai khung cua trang web hien co thi bo file nay,
// chi can giu 4 ham: api, post (tu cho khi AI bi gioi han toc do), esc, sleep.
(function () {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function api(path, opts = {}) {
    const init = { method: opts.method || "GET", headers: {} };
    if (opts.body !== undefined) { init.headers["content-type"] = "application/json"; init.body = JSON.stringify(opts.body); }
    const res = await fetch(path, init);
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  // Goi API AI: neu server bao {wait: giay} (cho gioi han toc do cua nha cung cap AI) thi doi roi goi lai
  async function post(path, body, onWait) {
    let waited = 0;
    for (;;) {
      const r = await api(path, { method: "POST", body });
      if (r.data && r.data.wait) {
        const w = Math.max(1, Math.min(120, r.data.wait));
        for (let s = w; s > 0; s--) { if (onWait) onWait(s, r.data.label); await sleep(1000); }
        waited += w;
        continue;
      }
      if (!r.ok) throw Object.assign(new Error((r.data && r.data.error) || "Có lỗi xảy ra, vui lòng thử lại."), { status: r.status });
      if (r.data && typeof r.data === "object") r.data._waited = waited;
      return r.data;
    }
  }

  async function mount(active) {
    const me = (await api("/api/me")).data;
    if (!me.user) { location.href = "/login?next=" + encodeURIComponent(location.pathname + location.hash); return null; }
    const u = me.user;
    const nav = [["/dashboard", "Khảo sát của tôi"], ["/import", "↳ Tải file lên", "sub"], ["/create", "Tạo khảo sát"], ["/analysis", "Phân tích kết quả"]];
    if (u.can_feedback) nav.push(["/feedback", "Hộp thư góp ý"]);
    nav.push(["/answered", "Đã trả lời"]);
    if (u.is_admin) nav.push(["/admin", "Quản trị"]);
    document.body.insertAdjacentHTML("afterbegin",
      `<div class="fx-top"><a class="fx-brand" href="/dashboard">Khảo sát</a><span class="fx-user">${esc(u.name)}</span></div>
       <div class="fx-wrap"><nav class="fx-side">${nav.map(([h, t, c]) => `<a href="${h}" class="${c || ""} ${h === active ? "on" : ""}">${esc(t)}</a>`).join("")}</nav><main class="fx-main" id="main"></main></div>`);
    return u;
  }

  window.KSApp = { esc, sleep, api, post, mount };
})();
