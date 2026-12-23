export function hostedOrigin(value = process.env.BSC_APP_ORIGIN) {
  if (!value || new URL(value).protocol !== 'https:' || new URL(value).origin !== value)
    throw Error('Provide the HTTPS origin of the BNB app without a path or set BSC_APP_ORIGIN.')
  return value
}
