export interface Cabin {
  id: string;
  code: string;
  name: string;
  descriptor: string;
  capacityTotal: number;
  hasPresentationScreen: boolean;
  displayOrder: number;
  isActive: boolean;
}

export interface Slot {
  id: string;
  code: string;
  startTime: string; // HH:mm, IST
  endTime: string;
  displayOrder: number;
  isActive: boolean;
}

export interface NonBookablePeriod {
  label: 'BUFFER' | 'LUNCH';
  startTime: string;
  endTime: string;
}

export interface Category {
  id: number;
  label: string;
  requiresSpecify: boolean;
  displayOrder: number;
}
