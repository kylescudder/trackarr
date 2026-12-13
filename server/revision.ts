// The release workflow builds the commit SHA into the image as TRACKARR_REVISION.
export const revision = () => process.env.TRACKARR_REVISION || 'development'
