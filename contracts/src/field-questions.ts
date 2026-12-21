// The field question schemas live in `processing.ts`, beside the Processing snapshot that carries them.
export {
  ANSWERED_FIELDS,
  ASKING_FIELDS,
  FIELD_ANSWER_TEXT_MAX_CHARACTERS,
  FieldAnswer,
  AskingFieldName,
  FIELD_QUESTION_READ_AS_MAX_CHARACTERS,
  FIELD_QUESTION_READ_AS_MAX_ENTRIES,
  FieldBasis,
  FieldQuestion,
  FieldQuestionChanged,
  type AskingField,
  type FieldAnswerDto,
  type FieldBasisDto,
  type FieldQuestionChangedDto,
  type FieldQuestionDto,
} from './processing.ts'
