import { env } from '../../config/env'
import type { MatchedPropertyCandidate } from '../../dao/newsletterPropertySearch.dao'
import { signUnsubscribeToken } from '../../lib/newsletterToken'
import { loadEmailTemplate } from '../email/emailTemplates'

export type RenderedNewsletterEmail = {
  subject: string
  html: string
  text: string
}

function formatPrice(price: any): string {
  if (price == null) return 'Price on Request'
  const num = typeof price === 'number' ? price : Number(price)
  if (Number.isNaN(num)) return String(price)
  return num.toLocaleString('en-IN')
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function renderNewsletterHtml(input: {
  summary: string
  listings: string
  unsubscribeUrl: string
}): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Your Auctra Property Digest</title>
</head>
<body style="margin:0;padding:0;background:#f4f7f6;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f7f6;">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;">
          <tr>
            <td style="background:#0b3a40;border-radius:12px 12px 0 0;padding:28px 32px;">
              <p style="margin:0;font-family:Georgia,Times New Roman,serif;font-size:22px;letter-spacing:0.12em;color:#ffffff;">AUCTRA</p>
              <p style="margin:8px 0 0;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:14px;color:#d5e8e4;">🔔 Property alerts</p>
            </td>
          </tr>
          <tr>
            <td style="background:#ffffff;padding:28px 32px 8px;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
              <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#344054;">${input.summary}</p>
              ${input.listings}
            </td>
          </tr>
          <tr>
            <td style="background:#ffffff;border-radius:0 0 12px 12px;padding:8px 32px 28px;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
              <p style="margin:16px 0 0;padding-top:16px;border-top:1px solid #e6eeec;font-size:12px;line-height:1.6;color:#98a2b3;">
                You received this because you subscribed to Auctra property alerts.<br />
                <a href="${input.unsubscribeUrl}" style="color:#0b3a40;">Unsubscribe</a>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`
}

function formatDate(date: Date | null): string {
  if (!date) return ''
  return date.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  })
}

export async function buildNewsletterEmail(options: {
  subscriptionId: string
  tokenVersion: number
  properties: MatchedPropertyCandidate[]
}): Promise<RenderedNewsletterEmail> {
  const rawToken = signUnsubscribeToken(
    options.subscriptionId,
    options.tokenVersion
  )
  if (!env.API_PUBLIC_URL) {
    throw new Error('API_PUBLIC_URL is not configured')
  }
  const apiPublicUrl = env.API_PUBLIC_URL.replace(/\/+$/, '')
  const unsubscribeUrl = `${apiPublicUrl}/api/v1/public/newsletter/unsubscribe?token=${encodeURIComponent(rawToken)}`

  const count = options.properties.length
  const summary =
    count === 0
      ? 'Here is your property alert.'
      : count === 1
        ? '1 property matches your saved search.'
        : `${count} properties match your saved search.`
  const subject =
    count > 0
      ? `Auctra Digest: ${count} New Auction ${count === 1 ? 'Property' : 'Properties'} Matching Your Criteria`
      : 'Auctra Digest: Your Property Search Update'

  // Build Plain Text
  let propertiesListText = ''
  if (count === 0) {
    propertiesListText =
      'No new or updated properties matching your criteria were found this week.\nWe will monitor upcoming auctions and notify you in your next digest.'
  } else {
    propertiesListText = options.properties
      .map((p, idx) => {
        const priceStr = formatPrice(p.reservePrice)
        const dateStr = formatDate(p.auctionStartsAt)
        const loc = [p.locality, p.city].filter(Boolean).join(', ')
        return `${idx + 1}. ${p.title}\n   Location: ${loc}\n   Reserve price: ₹${priceStr}${dateStr ? `\n   Auction date: ${dateStr}` : ''}`
      })
      .join('\n\n')
  }

  const rawTextTemplate = await loadEmailTemplate('newsletter.txt')
  const text = rawTextTemplate
    .replaceAll('{{propertiesList}}', propertiesListText)
    .replaceAll('{{unsubscribeUrl}}', unsubscribeUrl)

  const listings =
    count === 0
      ? `<p style="margin:0 0 8px;font-size:18px;line-height:1.4;font-weight:600;color:#0b3a40;">No new matches this cycle</p>
         <p style="margin:0;font-size:14px;line-height:1.6;color:#667085;">Nothing new matched your saved search. The next alert will include properties that fit.</p>`
      : options.properties
          .map((p) => {
            const priceStr = formatPrice(p.reservePrice)
            const dateStr = formatDate(p.auctionStartsAt)
            const loc = [p.locality, p.city].filter(Boolean).join(', ')
            const title = escapeHtml(p.title ?? 'Property')
            const place = escapeHtml(loc || 'Location unavailable')
            const auctionDateBlock = dateStr
              ? `<p style="margin:0;font-size:13px;line-height:1.5;color:#667085;">📅 ${escapeHtml(dateStr)}</p>`
              : ''

            return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 12px;">
              <tr>
                <td style="padding:16px 18px;background:#f7faf9;border:1px solid #e6eeec;border-left:4px solid #0b3a40;border-radius:8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
                  <p style="margin:0 0 6px;font-size:16px;line-height:1.4;font-weight:600;color:#0b3a40;">${title}</p>
                  <p style="margin:0 0 10px;font-size:14px;line-height:1.5;color:#667085;">${place}</p>
                  <p style="margin:0 0 6px;font-size:15px;line-height:1.4;font-weight:700;color:#0b3a40;">Reserve price · ₹${escapeHtml(priceStr)}</p>
                  ${auctionDateBlock}
                </td>
              </tr>
            </table>`
          })
          .join('\n')

  const html = renderNewsletterHtml({
    summary: escapeHtml(summary),
    listings,
    unsubscribeUrl: escapeHtml(unsubscribeUrl)
  })

  for (const property of options.properties) {
    const title = escapeHtml(property.title ?? 'Property')
    if (!html.includes(title)) {
      throw new Error('Newsletter HTML is missing a matched property')
    }
  }

  return {
    subject,
    html,
    text
  }
}
