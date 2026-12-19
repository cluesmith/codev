import { Button as AriaButton, type ButtonProps as AriaButtonProps } from 'react-aria-components/Button';
import './ui.css';

type ButtonProps = Omit<AriaButtonProps, 'className'> & {
  weight?: 'primary' | 'secondary' | 'ghost' | 'danger';
};

export function Button({ weight = 'secondary', ...props }: ButtonProps) {
  return <AriaButton {...props} className="ui-button" data-weight={weight} />;
}
