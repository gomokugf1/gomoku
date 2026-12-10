// server/email-template.js
// The signup code email. Table based and inline styled, like the EmailLogin
// example, but dressed in the gomoku colours (wood, gold, black/white stones).

'use strict';

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Build the one-time-code email.
 * @returns {{subject: string, text: string, html: string}}
 */
function buildOtpEmail({ appName, code, expiresMinutes }) {
  const name = escapeHtml(appName);
  const safeCode = escapeHtml(code);
  const minutes = escapeHtml(String(expiresMinutes));
  const subject = code + ' is your ' + appName + ' signup code';

  const text = [
    'Hi,',
    '',
    'Use this code to finish signing up for ' + appName + ':',
    '',
    '    ' + code,
    '',
    'The code expires in ' + expiresMinutes + ' minutes and can be used only once.',
    "If you didn't ask for it, you can safely ignore this email.",
    '',
    '\u2014 ' + appName,
  ].join('\n');

  const html = [
    '<!doctype html>',
    '<html lang="en">',
    '  <body style="margin:0;padding:0;background-color:#2b2118;">',
    '    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#2b2118;padding:32px 12px;">',
    '      <tr>',
    '        <td align="center">',
    '          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background-color:#4a3828;border:2px solid #8b5a2b;border-radius:16px;overflow:hidden;">',
    '            <tr>',
    '              <td style="padding:30px 32px 6px 32px;text-align:center;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;">',
    '                <div style="font-size:13px;letter-spacing:4px;font-weight:700;color:#e2a84b;">GOMOKU</div>',
    '                <div style="margin-top:8px;font-size:22px;font-weight:700;color:#f0e2c8;">' + name + '</div>',
    '              </td>',
    '            </tr>',
    '            <tr>',
    '              <td style="padding:18px 32px 0 32px;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;">',
    '                <h1 style="margin:0 0 10px 0;font-size:20px;line-height:1.3;font-weight:700;color:#f0e2c8;">Your signup code</h1>',
    '                <p style="margin:0 0 22px 0;font-size:15px;line-height:1.6;color:#e8d6bb;">',
    '                  Hi, enter this code on the signup form to finish making your account.',
    '                </p>',
    '              </td>',
    '            </tr>',
    '            <tr>',
    '              <td style="padding:0 32px;">',
    '                <div style="background-color:#2b2118;border:1px solid #8b5a2b;border-radius:12px;padding:20px 12px;text-align:center;font-family:\'SFMono-Regular\',Consolas,\'Liberation Mono\',Menlo,monospace;font-size:34px;font-weight:700;letter-spacing:10px;color:#e2a84b;">',
    '                  ' + safeCode,
    '                </div>',
    '              </td>',
    '            </tr>',
    '            <tr>',
    '              <td style="padding:16px 32px 0 32px;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;">',
    '                <p style="margin:0;font-size:13px;line-height:1.6;color:#bfa986;">',
    '                  This code expires in <strong style="color:#e8d6bb;">' + minutes + ' minutes</strong> and can be used only once.',
    '                </p>',
    '              </td>',
    '            </tr>',
    '            <tr>',
    '              <td style="padding:24px 32px 30px 32px;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;">',
    '                <hr style="border:none;border-top:1px solid #8b5a2b;margin:0 0 16px 0;" />',
    '                <p style="margin:0;font-size:12px;line-height:1.6;color:#bfa986;">',
    "                  If you didn't ask for this email, you can safely ignore it. Someone may have typed your address by mistake.",
    '                </p>',
    '              </td>',
    '            </tr>',
    '          </table>',
    '          <p style="max-width:480px;margin:16px auto 0 auto;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:11px;color:#8b7a63;text-align:center;">',
    '            Sent by ' + name,
    '          </p>',
    '        </td>',
    '      </tr>',
    '    </table>',
    '  </body>',
    '</html>',
  ].join('\n');

  return { subject, text, html };
}

module.exports = { buildOtpEmail };
