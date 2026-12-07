// Device class and bot detection from the User-Agent. Nothing is read from the device: the browser
// already sends this header with every request.

const BOT = /bot\b|crawler|spider|slurp|facebookexternalhit|facebookcatalog|meta-externalagent|slackbot|slack-imgproxy|twitterbot|linkedinbot|discordbot|telegrambot|whatsapp|skypeuripreview|embedly|quora link preview|pinterest|redditbot|applebot|googlebot|google-inspectiontool|bingbot|yandex|duckduckbot|baiduspider|ahrefs|semrush|mj12bot|petalbot|bytespider|gptbot|claudebot|claude-user|perplexity|headlesschrome|lighthouse|curl\/|wget\/|python-requests|python-urllib|go-http-client|node-fetch|^node$|undici|axios\/|okhttp|java\/|libwww|httpie|postman|insomnia|httpclient|scrapy|preview|validator|monitor|uptime/i;

export interface UaInfo { isBot: boolean; device: string; os: string; browser: string }

export function parseUa(ua: string | null | undefined): UaInfo {
  const s = ua ?? '';
  if (!s.trim()) return { isBot: true, device: 'unknown', os: 'unknown', browser: 'none' };
  const isBot = BOT.test(s);
  const os = /iphone|ipad|ipod|ios/i.test(s) ? 'ios'
    : /android/i.test(s) ? 'android'
    : /windows/i.test(s) ? 'windows'
    : /mac os x|macintosh/i.test(s) ? 'mac'
    : /cros/i.test(s) ? 'chromeos'
    : /linux/i.test(s) ? 'linux'
    : 'other';
  const device = isBot ? 'bot'
    : /ipad|tablet|kindle|silk/i.test(s) || (/android/i.test(s) && !/mobile/i.test(s)) ? 'tablet'
    : /mobi|iphone|ipod|android/i.test(s) ? 'mobile'
    : 'desktop';
  // In-app browsers first: they tell us which app the tap happened in.
  const browser = /instagram/i.test(s) ? 'instagram_app'
    : /fban|fbav|fb_iab|fbios/i.test(s) ? 'facebook_app'
    : /musical_ly|bytedance|tiktok/i.test(s) ? 'tiktok_app'
    : /linkedinapp/i.test(s) ? 'linkedin_app'
    : /twitter|xapp/i.test(s) ? 'x_app'
    : /threads|barcelona/i.test(s) ? 'threads_app'
    : /com\.google\.ios\.youtube|youtube/i.test(s) ? 'youtube_app'
    : /edg\//i.test(s) ? 'edge'
    : /opr\/|opera/i.test(s) ? 'opera'
    : /samsungbrowser/i.test(s) ? 'samsung'
    : /firefox|fxios/i.test(s) ? 'firefox'
    : /chrome|crios/i.test(s) ? 'chrome'
    : /safari/i.test(s) ? 'safari'
    : 'other';
  return { isBot, device, os, browser };
}
