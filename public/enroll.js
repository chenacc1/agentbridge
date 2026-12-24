// Redeem a short-lived enrollment ticket issued by an already-paired phone.
// The ticket is the authorization; this page only turns it into a normal
// HttpOnly device cookie for this origin.
(async () => {
  const status = document.getElementById("status");
  const continueLink = document.getElementById("continue");
  const params = new URLSearchParams(location.search);
  const ticket = params.get("ticket") || "";
  const ticketId = params.get("ticketId") || "";
  const key = params.get("key") || "";

  const fail = (message) => {
    status.textContent = message;
    continueLink.hidden = false;
  };

  if (!ticket || !ticketId) {
    fail("这个登记链接不完整，请让旧手机重新生成二维码。");
    return;
  }

  try {
    if (key) {
      const response = await fetch("/api/access", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key }),
      });
      if (!response.ok) throw new Error("访问密钥不正确或已经更换，请让旧手机重新生成二维码。");
    }
    const response = await fetch("/api/devices/enroll", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket, ticketId, deviceName: "新手机" }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `登记失败（HTTP ${response.status}）`);
    status.textContent = "登记成功，正在进入控制台……";
    location.replace("/");
  } catch (error) {
    fail(`${error.message || "登记失败"} 请让旧手机重新生成二维码后再试。`);
  }
})();
