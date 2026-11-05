import type { Shape } from '../../define.ts';
import type tr from './tr.ts';

const en: Shape<typeof tr> = {
  validation: {
    email: 'Enter a valid email address.',
    emailTooLong: 'Email address is too long.',
    code: (length: number) => `Enter the ${length}-digit code.`,
  },
  routes: {
    foreignOrigin: "This request didn't come from this site.",
    jsonRequired: 'The request must be JSON.',
    unavailable: "Can't sign in right now. Try again in a moment.",
    invalidRequest: 'Invalid request.',
    handoffGone: "This sign-in link isn't valid anymore. Ask your trainer for a new QR code.",
    codeLength: (length: number) => `The code must be ${length} digits.`,
    join: {
      invalid: "That code is wrong. Check the code your trainer gave you.",
      locked: 'Too many wrong attempts. Ask your trainer for a new QR code.',
      used: 'This code has already been used. Ask your trainer for a new QR code.',
      expired: 'This code has expired. Ask your trainer for a new QR code.',
      none: "No valid invite found. Ask your trainer for a new QR code.",
      archived: 'This account is closed. Talk to your trainer.',
    },
  },
  loginScreen: {
    newCodeTitle: 'Ask your trainer for a new QR code',
    newCodeBody: "You're not signed in on this phone. Scan the new QR code your trainer shows you with your phone camera.",
    loggedOutTitle: "You're signed out",
    loggedOutBody: 'To sign back in, ask your trainer for a new QR code and scan it with your phone camera.',
    enterCode: 'Enter the code manually',
    signingIn: 'Signing in…',
    retry: 'Try again',
  },
  login: {
    title: 'Sign in',
    welcomeBack: 'Welcome back.',
    trainerPrompt: 'Are you a trainer?',
    trainerLink: 'Sign in here',
  },
  join: {
    title: 'Join',
    sessionClosed: 'Your session has ended. Ask your trainer for a new QR code.',
    failed: "Couldn't sign in.",
    brokenLink: 'The link is broken. Scan the QR code again.',
    welcome: 'Welcome to your workouts.',
    stepLabel: (step: number, total: number) => `Step ${step} of ${total}`,
    confirmTitle: 'Confirm your code',
    confirmBody: "If you came from the QR code, the code is filled in. Next you'll add the app to your home screen.",
    scanTitle: 'Scan the QR code',
    scanBody: 'Scan the QR code your trainer shows you with your phone camera, or open the link they sent.',
    codeLabel: 'Invite code',
    codeHint: (length: number) => `The ${length}-digit code from your trainer. It can be used once.`,
    continue: 'Continue',
    installStep: {
      title: 'Add the app to your home screen',
      body: "You're in. Open your program full screen from the home screen icon, without the browser bar; the app signs you in by itself.",
      installedBody: 'The app is installed. From now on your program opens from the icon on your home screen.',
    },
  },
  trainer: {
    tagline: 'Strong workouts. Smart coaching.',
    errors: {
      yetkisiz: "This GitHub account isn't the owner of the app.",
      iptal: 'GitHub sign-in was interrupted.',
      oturum_suresi: 'The sign-in request expired. Try again.',
      github_hatasi: "Couldn't connect to GitHub. Try again.",
      github_kapali: "GitHub sign-in isn't configured for this installation.",
      kod_yok: "GitHub didn't send an authorization code. Try again.",
    },
    failed: "Couldn't sign in.",
    github: 'Continue with GitHub',
    githubHint: 'Trainer sign-in. Opens with the account that owns the app.',
    githubMissing: { before: 'To enable GitHub sign-in, set ', between: ' and ', after: '.' },
    fallback: 'backup method',
    clientHint: "If you're a client, use the QR code your trainer gave you.",
    emailLabel: 'Email address',
    emailPlaceholder: 'name@example.com',
    sendCode: 'Send sign-in code',
    sending: 'Sending…',
    codeSent: 'Sign-in code sent.',
    codeValidity: 'The code is valid for 5 minutes and can be used once.',
    codeLabel: (email: string, length: number) => `${length}-digit code sent to ${email}`,
    verify: 'Sign in',
    verifying: 'Checking…',
    changeEmail: 'Change address',
  },
  api: {
    codeFailed: 'The code is wrong or has expired. Request a new one if needed.',
    unavailable: "Can't sign in right now. Try again in a moment.",
  },
  mail: {
    subject: (code: string) => `Your sign-in code: ${code}`,
    body: (code: string) =>
      `Your sign-in code: ${code}\n\nThe code is valid for 5 minutes and can be used once. If you didn't request this, you can ignore it.`,
  },
};

export default en;
