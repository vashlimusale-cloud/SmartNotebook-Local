declare module 'simplify-js' {
  interface Point {
    x: number;
    y: number;
  }
  export default function simplify(
    points: Point[],
    tolerance?: number,
    highestQuality?: boolean,
  ): Point[];
}
