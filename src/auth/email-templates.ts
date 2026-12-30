export interface EmailTemplate {
  subject: string;
  textContent: string;
  htmlContent: string;
}

const escapeHtml = (value: string) => value
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const layout = (title: string, intro: string, content: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3f5f7;font-family:Arial,Helvetica,sans-serif;color:#17253a">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f5f7;padding:32px 12px"><tr><td align="center">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#fff;border-radius:18px;overflow:hidden">
      <tr><td style="background:#17253a;padding:26px 32px"><div style="font-size:22px;font-weight:800;color:#fff">Sport<span style="color:#e2c476">LK</span></div><div style="margin-top:5px;font-size:10px;letter-spacing:2px;font-weight:700;color:#b8c1cc">YOUR GAME. YOUR PEOPLE.</div></td></tr>
      <tr><td style="padding:36px 32px 24px"><h1 style="margin:0 0 12px;font-size:25px;line-height:1.25;color:#17253a">${title}</h1><p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#5b6572">${intro}</p>${content}</td></tr>
      <tr><td style="padding:0 32px 30px"><div style="border-top:1px solid #e8ebef;padding-top:18px;font-size:12px;line-height:1.6;color:#8a929d">SportLK | Play together.</div></td></tr>
    </table>
  </td></tr></table>
</body></html>`;

const actionContent = (url: string, safeUrl: string, label: string, detail: string) => `
  <table role="presentation" cellspacing="0" cellpadding="0"><tr><td bgcolor="#17253a" style="border-radius:10px"><a href="${safeUrl}" style="display:inline-block;padding:14px 24px;border-radius:10px;color:#fff;text-decoration:none;font-size:14px;font-weight:700">${label}</a></td></tr></table>
  <p style="margin:24px 0 0;font-size:13px;line-height:1.7;color:#697586">${detail}</p>
  <p style="margin:18px 0 0;font-size:13px;line-height:1.7;color:#697586">If the button does not open, copy this link into your browser:</p>
  <p style="margin:6px 0 0;word-break:break-all;font-size:12px;line-height:1.6"><a href="${safeUrl}" style="color:#8b6b2d">${escapeHtml(url)}</a></p>`;

const actionTemplate = (options: {
  subject: string; title: string; intro: string; url: string; label: string; detail: string; fallback: string;
}): EmailTemplate => {
  const safeUrl = escapeHtml(options.url);
  return {
    subject: options.subject,
    textContent: `SPORTLK\n\n${options.title}\n\n${options.intro}\n\n${options.label}: ${options.url}\n\n${options.detail}\n\n${options.fallback}`,
    htmlContent: layout(options.title, options.intro, actionContent(options.url, safeUrl, options.label, options.detail)),
  };
};

export const passwordResetEmail = (resetUrl: string): EmailTemplate => actionTemplate({
  subject: 'Reset your SportLK password',
  title: 'Reset your password',
  intro: 'We received a request to change the password for your SportLK account. Use the button below to choose a new password.',
  url: resetUrl,
  label: 'Choose a new password',
  detail: 'This secure link expires in 30 minutes and can only be used once.',
  fallback: 'If you did not request a password reset, you can ignore this email. Your password will remain unchanged.',
});

export const registrationVerificationEmail = (verificationUrl: string): EmailTemplate => actionTemplate({
  subject: 'Verify your SportLK email address',
  title: 'Verify your email address',
  intro: 'Thanks for joining SportLK. Confirm that this email address belongs to you to finish setting up your account.',
  url: verificationUrl,
  label: 'Verify email address',
  detail: 'This verification link expires in 24 hours and can only be used once.',
  fallback: 'If you did not create a SportLK account, you can ignore this email.',
});

export const welcomeEmail = (name: string, signInUrl: string): EmailTemplate => {
  const safeName = escapeHtml(name);
  const safeUrl = escapeHtml(signInUrl);
  return {
    subject: 'Welcome to SportLK',
    textContent: `SPORTLK\n\nWelcome to SportLK, ${name}!\n\nYour email is verified and your account is ready. Sign in to find your people and get in the game: ${signInUrl}`,
    htmlContent: layout(`Welcome to SportLK, ${safeName}!`, 'Your email is verified and your account is ready. Find your people, join a team, and get in the game.', `<table role="presentation" cellspacing="0" cellpadding="0"><tr><td bgcolor="#17253a" style="border-radius:10px"><a href="${safeUrl}" style="display:inline-block;padding:14px 24px;border-radius:10px;color:#fff;text-decoration:none;font-size:14px;font-weight:700">Open SportLK</a></td></tr></table>`),
  };
};

export const passwordChangedEmail = (): EmailTemplate => ({
  subject: 'Your SportLK password was changed',
  textContent: 'SPORTLK SECURITY NOTICE\n\nThe password for your SportLK account was just changed. If this was you, no action is needed. If you did not make this change, reset your password immediately and contact SportLK support.',
  htmlContent: layout('Your password was changed', 'The password for your SportLK account was just changed.', '<p style="margin:0;font-size:13px;line-height:1.7;color:#697586">If this was you, no action is needed. If you did not make this change, reset your password immediately and contact SportLK support.</p>'),
});

export const accountUpdatedEmail = (name: string, changes: string[]): EmailTemplate => {
  const safeName = escapeHtml(name);
  const safeChanges = changes.map((change) => `<li style="margin:0 0 8px">${escapeHtml(change)}</li>`).join('');
  const summary = changes.map((change) => `- ${change}`).join('\n');
  return {
    subject: 'Your SportLK account details were updated',
    textContent: `SPORTLK ACCOUNT NOTICE\n\nHi ${name},\n\nThese details on your account were updated:\n${summary}\n\nIf you did not make these changes, contact SportLK support.`,
    htmlContent: layout(`Account details updated`, `Hi ${safeName}, these details on your SportLK account were updated:`, `<ul style="margin:0 0 20px;padding-left:20px;font-size:14px;line-height:1.6;color:#5b6572">${safeChanges}</ul><p style="margin:0;font-size:13px;line-height:1.7;color:#697586">If you did not make these changes, contact SportLK support.</p>`),
  };
};
