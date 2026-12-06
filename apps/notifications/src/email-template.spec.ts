import type { NotificationJob } from '@absher/contracts';
import { escapeHtml, renderNotificationEmail } from './email-template.js';

describe('renderNotificationEmail', () => {
  it('renders the Absher-branded OTP template with brand tokens and code', () => {
    const job: NotificationJob = {
      eventId: 'evt-1',
      type: 'auth.password_reset',
      recipientUserId: 'user-1',
      recipientEmail: 'ahmad@gmail.com',
      recipientName: 'Ahmad',
      resetCode: '482910',
      expiresInMinutes: 10,
    };

    const html = renderNotificationEmail(job, {
      title: 'Absher password reset code',
      body: 'Plain fallback',
    });

    expect(html).toContain('<!doctype html>');
    expect(html).toContain('#0b2240');
    expect(html).toContain('#8ac5a7');
    expect(html).toContain('#f7feff');
    expect(html).toContain('أبشر');
    expect(html).toContain('482910');
    expect(html).toContain('Expires in 10 minutes');
  });

  it('escapes HTML characters in user-supplied fields', () => {
    const job: NotificationJob = {
      eventId: 'evt-2',
      type: 'provider.verification_updated',
      recipientUserId: 'user-2',
      recipientEmail: 'prov@gmail.com',
      recipientName: '<script>alert(1)</script>',
      verificationStatus: 'rejected',
      rejectionReason: 'Blurry <img src=x onerror=alert(1)> ID',
    };

    const html = renderNotificationEmail(job, {
      title: 'Verification updated',
      body: 'Rejected',
    });

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('renders the Absher-branded registration verification OTP template', () => {
    const job: NotificationJob = {
      eventId: 'evt-reg-1',
      type: 'auth.email_verification',
      recipientEmail: 'noura@gmail.com',
      recipientName: 'Noura',
      verificationCode: '739104',
      expiresInMinutes: 10,
    };

    const html = renderNotificationEmail(job, {
      title: 'Absher email verification code',
      body: 'Plain fallback',
    });

    expect(html).toContain('<!doctype html>');
    expect(html).toContain('Verify Your Email');
    expect(html).toContain('739104');
    expect(html).toContain('Expires in 10 minutes');
  });

  it('escapes quotes and ampersands cleanly', () => {
    expect(escapeHtml(`A & "B" 'C'`)).toBe('A &amp; &quot;B&quot; &#39;C&#39;');
  });
});
