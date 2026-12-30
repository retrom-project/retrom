"use client";
import Image from "next/image";
import Link from "next/link";
import { BrandMark } from "./brand-mark";
import { coverThumbUrl } from "@/lib/media-url";
import type { Game } from "@/lib/api/types";

export function GameListIdentity({
  game,
  href,
  onClick,
}: {
  game: Game;
  href: string;
  onClick?: () => void;
}) {
  const cover = game.media.find((media) => media.kind === "cover");
  return (
    <Link className="library-list-main" href={href} prefetch={false} onClick={onClick}>
      <span className="library-list-thumb">
        {cover ? (
          <Image src={coverThumbUrl(cover.url)} alt="" fill sizes="48px" unoptimized />
        ) : (
          <BrandMark variant="glyph" className="library-list-thumb-fallback" />
        )}
      </span>
      <span className="library-list-copy">
        <strong title={game.title}>{game.title}</strong>
        <small>
          <span>{game.directoryName}</span>
          {game.releaseYear ? <span>{game.releaseYear}</span> : null}
        </small>
      </span>
    </Link>
  );
}
