import type { NotificationJob } from '@absher/contracts';

type BadgeTone = 'navy' | 'success' | 'danger';

interface HighlightBox {
  label: string;
  value: string;
  sublabel?: string;
  tone?: BadgeTone;
  isCode?: boolean;
}

interface EmailTemplateInput {
  preheader: string;
  badge: string;
  badgeTone: BadgeTone;
  title: string;
  greeting?: string;
  paragraphs: string[];
  highlightBox?: HighlightBox;
  footerNote?: string;
}

// Brand tokens sampled from Absher-Frontend (AuthLayout.css & LandingPage.css).
const BRAND = {
  bg: '#f7feff',
  surface: '#ffffff',
  navy: '#0b2240',
  navyDeep: '#082543',
  green: '#8ac5a7',
  title: '#131511',
  text: '#2d302a',
  muted: '#595c57',
  border: '#e3eefc',
  controlBorder: '#e9e9e9',
  successBg: '#eaf8dc',
  successText: '#16390d',
  dangerBg: '#fef3f2',
  dangerText: '#b42318',
  navyTintBg: '#eef3f9',
} as const;

const FONT_STACK =
  "'Alexandria', 'Cairo', 'Segoe UI', Tahoma, Arial, sans-serif";
const MONO_STACK =
  "ui-monospace, 'SFMono-Regular', Menlo, Consolas, 'Courier New', monospace";

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toneColors(tone: BadgeTone): {
  bg: string;
  text: string;
  border: string;
} {
  switch (tone) {
    case 'success':
      return {
        bg: BRAND.successBg,
        text: BRAND.successText,
        border: BRAND.green,
      };
    case 'danger':
      return {
        bg: BRAND.dangerBg,
        text: BRAND.dangerText,
        border: '#fecdca',
      };
    case 'navy':
    default:
      return {
        bg: BRAND.navyTintBg,
        text: BRAND.navy,
        border: BRAND.border,
      };
  }
}

function renderHighlightBox(box: HighlightBox): string {
  const tone = box.tone ?? 'navy';
  const colors = toneColors(tone);

  if (box.isCode) {
    return `
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin: 24px 0;">
        <tr>
          <td align="center" style="background-color: ${BRAND.bg}; border: 1.5px solid ${BRAND.green}; border-radius: 10px; padding: 22px 16px;">
            <div style="font-size: 12px; font-weight: 600; letter-spacing: 0.6px; text-transform: uppercase; color: ${BRAND.muted}; margin-bottom: 10px;">
              ${escapeHtml(box.label)}
            </div>
            <div dir="ltr" style="font-family: ${MONO_STACK}; font-size: 34px; font-weight: 700; letter-spacing: 8px; line-height: 1.2; color: ${BRAND.navy};">
              ${escapeHtml(box.value)}
            </div>
            ${
              box.sublabel
                ? `<div style="font-size: 13px; color: ${BRAND.muted}; margin-top: 10px;">${escapeHtml(box.sublabel)}</div>`
                : ''
            }
          </td>
        </tr>
      </table>`;
  }

  return `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin: 22px 0;">
      <tr>
        <td style="background-color: ${colors.bg}; border: 1px solid ${colors.border}; border-radius: 10px; padding: 16px 18px;">
          <div style="font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.4px; color: ${colors.text}; margin-bottom: 6px;">
            ${escapeHtml(box.label)}
          </div>
          <div style="font-size: 16px; font-weight: 700; color: ${colors.text}; line-height: 1.5;">
            ${escapeHtml(box.value)}
          </div>
          ${
            box.sublabel
              ? `<div style="font-size: 13px; color: ${BRAND.muted}; margin-top: 6px;">${escapeHtml(box.sublabel)}</div>`
              : ''
          }
        </td>
      </tr>
    </table>`;
}

function renderEmailShell(input: EmailTemplateInput): string {
  const badgeColors = toneColors(input.badgeTone);
  const paragraphsHtml = input.paragraphs
    .map(
      (paragraph) =>
        `<p style="margin: 0 0 14px; font-size: 15px; line-height: 1.7; color: ${BRAND.text};">${escapeHtml(paragraph)}</p>`,
    )
    .join('');

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(input.title)}</title>
  </head>
  <body style="margin: 0; padding: 0; background-color: ${BRAND.bg}; font-family: ${FONT_STACK}; color: ${BRAND.text}; -webkit-font-smoothing: antialiased;">
    <div style="display: none; max-height: 0; overflow: hidden; opacity: 0; mso-hide: all;">
      ${escapeHtml(input.preheader)}
    </div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: ${BRAND.bg}; padding: 32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width: 560px; background-color: ${BRAND.surface}; border: 1px solid ${BRAND.border}; border-radius: 12px; overflow: hidden; box-shadow: 0 2px 5px rgba(0, 30, 40, 0.06);">
            <tr>
              <td style="background-color: ${BRAND.navy}; padding: 22px 28px;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                  <tr>
                    <td align="left" valign="middle">
                      <span style="font-size: 20px; font-weight: 700; color: #ffffff; letter-spacing: 0.2px;">Absher</span>
                      <span style="display: block; font-size: 12px; color: #c8d2d9; margin-top: 2px;">Trusted Local Services Marketplace</span>
                    </td>
                    <td align="right" valign="middle" dir="rtl">
                      <span style="font-size: 22px; font-weight: 700; color: #ffffff;">أبشر</span>
                      <span style="display: inline-block; margin-right: 6px; padding: 2px 8px; border-radius: 999px; background-color: ${BRAND.green}; color: ${BRAND.navyDeep}; font-size: 12px; font-weight: 700;">✓</span>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="height: 4px; background-color: ${BRAND.green}; font-size: 0; line-height: 0;">&nbsp;</td>
            </tr>
            <tr>
              <td style="padding: 28px 28px 24px;">
                <div style="display: inline-block; padding: 5px 12px; border-radius: 999px; background-color: ${badgeColors.bg}; color: ${badgeColors.text}; font-size: 12px; font-weight: 600; margin-bottom: 16px;">
                  ${escapeHtml(input.badge)}
                </div>
                <h1 style="margin: 0 0 14px; font-size: 22px; font-weight: 700; line-height: 1.35; color: ${BRAND.title};">
                  ${escapeHtml(input.title)}
                </h1>
                ${
                  input.greeting
                    ? `<p style="margin: 0 0 14px; font-size: 15px; line-height: 1.7; color: ${BRAND.text}; font-weight: 500;">${escapeHtml(input.greeting)}</p>`
                    : ''
                }
                ${paragraphsHtml}
                ${input.highlightBox ? renderHighlightBox(input.highlightBox) : ''}
                ${
                  input.footerNote
                    ? `<p style="margin: 18px 0 0; padding-top: 16px; border-top: 1px solid ${BRAND.controlBorder}; font-size: 13px; line-height: 1.6; color: ${BRAND.muted};">${escapeHtml(input.footerNote)}</p>`
                    : ''
                }
              </td>
            </tr>
            <tr>
              <td style="background-color: ${BRAND.navyDeep}; padding: 16px 28px; text-align: center;">
                <p style="margin: 0; font-size: 12px; color: #c8d2d9; line-height: 1.5;">
                  Absher (أبشر) · Damascus, Syria
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

export function renderNotificationEmail(
  job: NotificationJob,
  message: { title: string; body: string },
): string {
  const recipient = job.recipientName?.trim() || 'there';
  const greeting = `Hello ${recipient},`;

  switch (job.type) {
    case 'auth.password_reset': {
      const expires = job.expiresInMinutes ?? 10;
      return renderEmailShell({
        preheader: `Your Absher verification code is ${job.resetCode}`,
        badge: 'Account Security',
        badgeTone: 'navy',
        title: message.title,
        greeting,
        paragraphs: [
          'Use the 6-digit verification code below to continue resetting your Absher account password.',
        ],
        highlightBox: {
          label: 'Verification Code',
          value: job.resetCode ?? '',
          sublabel: `Expires in ${expires} minutes · Never share this code with anyone`,
          tone: 'navy',
          isCode: true,
        },
        footerNote:
          'If you did not request a password reset, you can safely ignore this email—your account remains secure.',
      });
    }

    case 'auth.email_verification': {
      const expires = job.expiresInMinutes ?? 10;
      return renderEmailShell({
        preheader: `Your Absher email verification code is ${job.verificationCode}`,
        badge: 'Verify Your Email',
        badgeTone: 'success',
        title: message.title,
        greeting,
        paragraphs: [
          'Welcome to Absher! Enter the 6-digit verification code below to confirm your email address and activate your account.',
        ],
        highlightBox: {
          label: 'Verification Code',
          value: job.verificationCode ?? '',
          sublabel: `Expires in ${expires} minutes · Never share this code with anyone`,
          tone: 'navy',
          isCode: true,
        },
        footerNote:
          'If you did not sign up for Absher, you can safely ignore this email.',
      });
    }

    case 'offer.created':
      return renderEmailShell({
        preheader: message.body,
        badge: 'New Offer',
        badgeTone: 'success',
        title: message.title,
        greeting,
        paragraphs: [message.body],
        highlightBox: {
          label: job.categoryName
            ? `${job.categoryName} Request`
            : 'Service Offer',
          value:
            job.amount === undefined
              ? 'Open your Absher requests to review this offer'
              : `${job.amount} SYP`,
          sublabel:
            'Log in to Absher to view provider details or accept the offer.',
          tone: 'success',
        },
      });

    case 'offer.accepted':
      return renderEmailShell({
        preheader: message.body,
        badge: 'Offer Accepted',
        badgeTone: 'success',
        title: message.title,
        greeting,
        paragraphs: [
          message.body,
          'Open your active jobs in Absher to coordinate details with the client.',
        ],
      });

    case 'provider.departed':
      return renderEmailShell({
        preheader: message.body,
        badge: 'On The Way',
        badgeTone: 'navy',
        title: message.title,
        greeting,
        paragraphs: [
          message.body,
          'You can check live job updates and chat directly in Absher.',
        ],
      });

    case 'job.completed':
      return renderEmailShell({
        preheader: message.body,
        badge: 'Completed',
        badgeTone: 'success',
        title: message.title,
        greeting,
        paragraphs: [
          message.body,
          'Thank you for completing this service through Absher.',
        ],
      });

    case 'post.cancelled':
      return renderEmailShell({
        preheader: message.body,
        badge: 'Job Cancelled',
        badgeTone: 'danger',
        title: message.title,
        greeting,
        paragraphs: [message.body],
      });

    case 'provider.verification_updated': {
      const approved = job.verificationStatus === 'verified';
      return renderEmailShell({
        preheader: message.body,
        badge: approved ? 'Account Verified' : 'Verification Update',
        badgeTone: approved ? 'success' : 'danger',
        title: message.title,
        greeting,
        paragraphs: [
          approved
            ? 'Your Absher provider identity verification has been approved. You can now submit offers on client requests.'
            : 'We reviewed your provider verification submission and could not approve it yet.',
        ],
        highlightBox:
          !approved && job.rejectionReason
            ? {
                label: 'Reviewer Note',
                value: job.rejectionReason,
                sublabel:
                  'Please update your verification document and resubmit.',
                tone: 'danger',
              }
            : undefined,
      });
    }

    default:
      return renderEmailShell({
        preheader: message.body,
        badge: 'Absher Update',
        badgeTone: 'navy',
        title: message.title,
        greeting,
        paragraphs: [message.body],
      });
  }
}
