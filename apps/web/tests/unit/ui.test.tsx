import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Badge, Button, Table } from "@/components/ui";

describe("ui", () => {
  it("disables a busy button so an action cannot be sent twice", () => {
    render(<Button busy>Approve</Button>);
    expect(screen.getByRole("button")).toBeDisabled();
  });
  it("shows the empty message when a table has no rows", () => {
    render(<Table head={["A"]} empty="Nothing here">{[]}</Table>);
    expect(screen.getByText("Nothing here")).toBeInTheDocument();
  });
  it("labels statuses in plain words", () => {
    render(<Badge value="in_review" />);
    expect(screen.getByText("in review")).toBeInTheDocument();
  });
});
