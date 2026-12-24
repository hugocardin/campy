import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildMessageAlertEmail } from "../../supabase/functions/send-message-alert/email";

describe("buildMessageAlertEmail", () => {
  it("renders English guest and park copy", () => {
    const guest = buildMessageAlertEmail({
      locale: "en",
      recipientName: "Ada",
      parkName: "Emerald Lake",
      senderName: "Park Host",
      preview: "See you Friday",
      inbox: "guest",
    });
    assert.match(guest.subject, /New message — Emerald Lake/);
    assert.match(guest.text, /Hi Ada,/);
    assert.match(guest.text, /Open Messages in your Campy account/);
    assert.match(guest.html, /See you Friday/);

    const park = buildMessageAlertEmail({
      locale: "en",
      recipientName: null,
      parkName: "Emerald Lake",
      senderName: "Ada",
      preview: "Is site 4 free?",
      inbox: "park",
    });
    assert.match(park.text, /Open the park Messages tab/);
  });

  it("renders French copy and escapes HTML", () => {
    const mail = buildMessageAlertEmail({
      locale: "fr",
      recipientName: "Camille",
      parkName: "Lac Émeraude",
      senderName: "Ada <script>",
      preview: "Bonjour <b>parc</b>",
      inbox: "park",
    });
    assert.match(mail.subject, /Nouveau message — Lac Émeraude/);
    assert.match(mail.text, /Bonjour Camille,/);
    assert.match(mail.html, /Ada &lt;script&gt;/);
    assert.match(mail.html, /Bonjour &lt;b&gt;parc&lt;\/b&gt;/);
    assert.doesNotMatch(mail.html, /<script>/);
  });

  it("renders Spanish copy", () => {
    const mail = buildMessageAlertEmail({
      locale: "es",
      recipientName: "Lucía",
      parkName: "Lago Esmeralda",
      senderName: "Ada",
      preview: "Nos vemos el viernes",
      inbox: "guest",
    });
    assert.match(mail.subject, /Nuevo mensaje — Lago Esmeralda/);
    assert.match(mail.text, /Hola Lucía,/);
    assert.match(mail.text, /Abra Mensajes en su cuenta de Campy/);
  });
});
