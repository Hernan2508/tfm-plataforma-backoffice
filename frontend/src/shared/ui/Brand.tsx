import "./Brand.css";
import symbol from "../assets/bigic-symbol.svg";

export function Brand() {
  return (
    <span className="bigic-brand">
      <span className="bigic-symbol" aria-hidden="true">
        <img src={symbol} alt="" />
      </span>
      <span className="bigic-wordmark">
        BIGIC <small>Integratel</small>
      </span>
    </span>
  );
}
