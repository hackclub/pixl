import type { SVGProps } from "react";
import { ICON_SPRITE } from "./iconSprite";

// Renders one glyph from the generated sprite (scripts/build-icon-sprite.ts)
// instead of bundling @hackclub/icons' full icon map into the client. Works in
// both server and client components; the sprite itself is a cached static file.
export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "width" | "height"> {
  glyph: string;
  size?: number;
}

export default function Icon({ glyph, size = 32, ...props }: IconProps) {
  return (
    <svg
      fillRule="evenodd"
      clipRule="evenodd"
      strokeLinejoin="round"
      strokeMiterlimit="1.414"
      xmlns="http://www.w3.org/2000/svg"
      aria-label={glyph}
      viewBox="0 0 32 32"
      preserveAspectRatio="xMidYMid meet"
      fill="currentColor"
      width={size}
      height={size}
      {...props}
    >
      <use href={`${ICON_SPRITE}#${glyph}`} xlinkHref={`${ICON_SPRITE}#${glyph}`} />
    </svg>
  );
}
